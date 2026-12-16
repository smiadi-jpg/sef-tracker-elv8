// PandaScore REST API — https://developers.pandascore.co
// Secret: PANDASCORE_TOKEN. Live scores ("running" matches with results) need a paid plan;
// fixtures/results work on the free plan.
import { getJson, parseJson } from '../util.js';
import { byPandaScore } from '../games.js';
import { upsertMatch, upsertTournament, addClub, rememberId } from '../sync.js';

const API = 'https://api.pandascore.co';
const get = (env, path) => getJson(API + path, { headers: { authorization: `Bearer ${env.PANDASCORE_TOKEN}`, accept: 'application/json' } });

const STATUS = { not_started: 'upcoming', running: 'live', finished: 'done', canceled: 'cancelled', postponed: 'postponed' };

function saudiSide(ctx, opp) {
  const t = opp?.opponent; if (!t) return null;
  return ctx.match(t.name, { provider: 'pandascore', id: t.id, country: t.location }) || (t.location === 'SA' ? { auto: true, t } : null);
}

async function save(env, ctx, m) {
  const [oa, ob] = m.opponents || [];
  if (!oa || !ob) return 0;
  let ca = saudiSide(ctx, oa), cb = saudiSide(ctx, ob);
  if (!ca && !cb) return 0;
  // auto-register Saudi teams PandaScore knows but we don't
  for (const side of [ca, cb]) if (side?.auto) {
    const id = await addClub(env, { name: side.t.name, logo: side.t.image_url || '', ids: { pandascore: [side.t.id] }, source: 'pandascore' });
    Object.assign(side, { id, ids: JSON.stringify({ pandascore: [side.t.id] }) });
  }
  for (const [side, o] of [[ca, oa], [cb, ob]]) if (side && !side.auto) await rememberId(env, side, 'pandascore', o.opponent.id);

  const game = byPandaScore(m.videogame?.slug);
  const tour = m.tournament || {};
  const tournamentId = await upsertTournament(env, {
    ext: `pandascore:serie:${m.serie_id || tour.serie_id || tour.id}`,
    name: [m.league?.name, m.serie?.full_name || m.serie?.name].filter(Boolean).join(' — ') || tour.name || m.name,
    game, tier: (m.serie?.tier || tour.tier || '').toString().toUpperCase(),
    start: (m.serie?.begin_at || tour.begin_at || '').slice(0, 10), end: (m.serie?.end_at || tour.end_at || '').slice(0, 10),
    logo: m.league?.image_url || '', prize: tour.prizepool || '', source: 'pandascore',
    url: m.league?.url || '',
  });
  const score = id => m.results?.find(r => r.team_id === id)?.score ?? null;
  const stream = (m.streams_list || []).find(s => s.main)?.raw_url || m.streams_list?.[0]?.raw_url || '';
  return upsertMatch(env, {
    ext: `pandascore:${m.id}`, tournamentId, game,
    at: m.begin_at || m.scheduled_at, status: STATUS[m.status] || 'upcoming',
    a: { name: oa.opponent.name, club: ca?.id, logo: oa.opponent.image_url },
    b: { name: ob.opponent.name, club: cb?.id, logo: ob.opponent.image_url },
    sa: m.status === 'not_started' ? null : score(oa.opponent.id), sb: m.status === 'not_started' ? null : score(ob.opponent.id),
    bestOf: m.number_of_games, stage: tour.name || '', stream, source: 'pandascore',
    maps: (m.games || []).filter(g => g.winner?.id).map(g => ({ n: g.position, winner: g.winner.id === oa.opponent.id ? 'a' : 'b' })),
  });
}

const knownIds = ctx => ctx.clubs.flatMap(c => [].concat(parseJson(c.ids, {}).pandascore || []));

// every minute: everything running right now (one request covers all games)
export async function live(env, ctx) {
  const list = await get(env, '/matches/running?per_page=100');
  let changed = 0;
  for (const m of list) changed += await save(env, ctx, m);
  return { changed, message: `${list.length} running` };
}

// every 15 min: upcoming + recent results for known Saudi teams
export async function schedule(env, ctx) {
  const ids = knownIds(ctx);
  let changed = 0, seen = 0;
  for (let i = 0; i < ids.length; i += 50) {
    const f = ids.slice(i, i + 50).join(',');
    for (const kind of ['upcoming', 'past']) {
      const list = await get(env, `/matches/${kind}?filter[opponent_id]=${f}&per_page=100&sort=${kind === 'past' ? '-' : ''}begin_at`);
      seen += list.length;
      for (const m of list) changed += await save(env, ctx, m);
    }
  }
  return { changed, message: `${ids.length} teams, ${seen} matches` };
}

// twice a day: find Saudi-registered teams (location SA) and link them
export async function discover(env, ctx) {
  let added = 0, linked = 0;
  for (let page = 1; page <= 5; page++) {
    const teams = await get(env, `/teams?filter[location]=SA&per_page=100&page=${page}`);
    for (const t of teams) {
      // link only: Saudi clubs come from Liquipedia's active Saudi teams or an admin. PandaScore's "location SA"
      // also holds national teams and small amateur sides, so it never creates clubs by itself.
      if (/^(team )?saudi( arabia)?$|^ksa$/i.test(t.name.trim())) continue;
      const c = ctx.match(t.name, { provider: 'pandascore', id: t.id });
      if (c) { await rememberId(env, c, 'pandascore', t.id); linked++; }
    }
    if (teams.length < 100) break;
  }
  return { changed: added, message: `linked ${linked}, added ${added}` };
}
