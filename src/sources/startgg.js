// start.gg GraphQL API — https://developer.start.gg/docs/intro
// Secret: STARTGG_TOKEN (free, from start.gg > Developer Settings).
// 1) every 30 min: tournaments hosted in Saudi Arabia (countryCode SA), with top-8 standings when finished
// 2) every 3 min: sets (matches) of tournaments an admin added under "Tracking" (id: startgg:<tournament-slug>)
import { getJson, toIso } from '../util.js';
import { guessGame } from '../games.js';
import { upsertTournament, upsertMatch, linkClub, upsertAchievement } from '../sync.js';

const API = 'https://api.start.gg/gql/alpha';
async function gql(env, query, variables) {
  const r = await getJson(API, {
    method: 'POST',
    headers: { authorization: `Bearer ${env.STARTGG_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  if (r.errors?.length) throw new Error('start.gg: ' + r.errors.map(e => e.message).join('; ').slice(0, 200));
  return r.data;
}

const EVENT_FIELDS = `id name slug state startAt numEntrants videogame { name }
  standings(query: { perPage: 8, page: 1 }) { nodes { placement entrant { name } } }`;

const TOURNAMENTS = `query($page:Int,$after:Timestamp){ tournaments(query:{ perPage: 15, page: $page, sortBy: "startAt desc",
  filter: { countryCode: "SA", afterDate: $after } }) { nodes { id name slug startAt endAt city venueName
  images { url type } events { ${EVENT_FIELDS} } } } }`;

const ONE = `query($slug:String){ tournament(slug:$slug){ id name slug startAt endAt city venueName images { url type }
  events { ${EVENT_FIELDS}
    sets(perPage: 40, page: 1, sortType: RECENT) { nodes { id state startAt startedAt completedAt fullRoundText
      slots { entrant { name } standing { stats { score { value } } } } } } } } }`;

const day = ts => (ts ? new Date(ts * 1000 + 3 * 3600e3).toISOString().slice(0, 10) : '');

async function saveEvent(env, ctx, t, e) {
  const img = k => t.images?.find(i => i.type === k)?.url || '';
  const state = { CREATED: 'upcoming', ACTIVE: 'live', COMPLETED: 'done' }[e.state] || '';
  const standings = (e.standings?.nodes || []).map(n => {
    const c = ctx.match(n.entrant?.name);
    return { rank: n.placement, name: n.entrant?.name || '', club_id: c?.id || null };
  });
  const tid = await upsertTournament(env, {
    ext: `startgg:event:${e.id}`, name: `${t.name} — ${e.name}`, game: guessGame(e.videogame?.name),
    start: day(e.startAt || t.startAt), end: day(t.endAt), venue: [t.venueName, t.city].filter(Boolean).join(' · '),
    format: e.numEntrants ? `${e.numEntrants} entrants` : '', logo: img('profile'), image: img('banner'),
    status: state || undefined, standings, source: 'startgg', url: `https://www.start.gg/${e.slug}`,
  });
  let changed = 0;
  for (const s of standings) if (s.club_id) {
    await linkClub(env, tid, s.club_id, { placement: String(s.rank) });
    if (e.state === 'COMPLETED' && s.rank <= 3) changed += await upsertAchievement(env, {
      ext: `startgg:${e.id}:${s.club_id}`, club: s.club_id, tournamentId: tid, title: `${t.name} — ${e.name}`,
      game: guessGame(e.videogame?.name), placement: String(s.rank), date: day(t.endAt || e.startAt), source: 'startgg',
      url: `https://www.start.gg/${e.slug}`,
    });
  }
  return { tid, changed };
}

export async function saudi(env, ctx) {
  const after = Math.floor(Date.now() / 1000) - 45 * 86400;
  let changed = 0, n = 0;
  for (let page = 1; page <= 3; page++) {
    const d = await gql(env, TOURNAMENTS, { page, after });
    const nodes = d.tournaments?.nodes || [];
    for (const t of nodes) for (const e of t.events || []) { n++; changed += (await saveEvent(env, ctx, t, e)).changed; }
    if (nodes.length < 15) break;
  }
  return { changed, message: `${n} Saudi events` };
}

export async function tracked(env, ctx) {
  const list = ctx.tracked.filter(t => t.id.startsWith('startgg:'));
  let changed = 0;
  for (const tr of list.slice(0, 4)) {
    const d = await gql(env, ONE, { slug: tr.id.slice(8) });
    const t = d.tournament; if (!t) continue;
    for (const e of t.events || []) {
      const { tid } = await saveEvent(env, ctx, t, e);
      for (const s of e.sets?.nodes || []) {
        const [a, b] = s.slots || [];
        if (!a?.entrant || !b?.entrant) continue;
        const ca = ctx.match(a.entrant.name), cb = ctx.match(b.entrant.name);
        const sc = x => { const v = x.standing?.stats?.score?.value; return v == null || v < 0 ? null : v; };
        changed += await upsertMatch(env, {
          ext: `startgg:set:${s.id}`, tournamentId: tid, game: guessGame(e.videogame?.name),
          at: toIso(s.startedAt || s.startAt || e.startAt || t.startAt), status: s.state === 3 ? 'done' : s.state === 2 ? 'live' : 'upcoming',
          a: { name: a.entrant.name, club: ca?.id }, b: { name: b.entrant.name, club: cb?.id },
          sa: s.state === 1 ? null : sc(a), sb: s.state === 1 ? null : sc(b), stage: s.fullRoundText || '',
          source: 'startgg', url: `https://www.start.gg/${e.slug}`,
        });
      }
    }
  }
  return { changed, message: `${list.length} tracked` };
}
