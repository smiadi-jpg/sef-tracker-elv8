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

// 3) every 20 min: each Saudi fighter linked to a start.gg profile (ids.startgg, from Liquipedia or an admin):
//    upcoming matches, upcoming tournaments, recent results with placement. Stored per player in player_feed.
const P_STAND = `query($slug:String){ user(slug:$slug){ player{ id gamerTag
  recentStandings(limit: 15){ placement entrant{ event{ id name slug numEntrants startAt videogame{ name }
    tournament{ name slug startAt endAt city countryCode images{ url type } } } } } } } }`;
const P_SETS = `query($slug:String){ user(slug:$slug){ player{ sets(perPage: 12, page: 1, filters:{ state:[1,2,6] }){ nodes{ id state startAt fullRoundText
  event{ name tournament{ name slug } } slots{ entrant{ name } } } } } } }`;
const P_UPCOMING = `query($slug:String){ user(slug:$slug){ tournaments(query:{ perPage: 10, page: 1, filter:{ upcoming: true } }){ nodes{
  id name slug startAt endAt city countryCode images{ url type } } } } }`;
const img = (t, k = 'profile') => t?.images?.find(i => i.type === k)?.url || t?.images?.[0]?.url || '';
const tourUrl = slug => (slug ? `https://www.start.gg/${slug.startsWith('tournament/') ? slug : 'tournament/' + slug}` : '');

export async function players(env) {
  const { results } = await env.DB.prepare(`SELECT p.id, json_extract(p.ids,'$.startgg') AS sg FROM players p LEFT JOIN player_feed f ON f.player_id=p.id
    WHERE p.active=1 AND json_extract(p.ids,'$.startgg') IS NOT NULL AND json_extract(p.ids,'$.startgg')<>'' ORDER BY COALESCE(f.updated,'') LIMIT 6`).all();
  let changed = 0; const errors = [];
  for (const p of results) {
    const slug = 'user/' + String(p.sg).replace(/^.*user\//, '');
    const feed = { slug, updated: new Date().toISOString(), results: [], sets: [], upcoming: [] };
    try {
      const d = await gql(env, P_STAND, { slug });
      feed.results = (d.user?.player?.recentStandings || []).filter(s => s.entrant?.event).map(s => {
        const e = s.entrant.event, t = e.tournament || {};
        return { place: s.placement, entrants: e.numEntrants || 0, event: e.name, game: e.videogame?.name || '', tournament: t.name || '', date: day(e.startAt || t.startAt), city: t.city || '', country: t.countryCode || '', logo: img(t), url: tourUrl(t.slug) };
      });
    } catch (e) { errors.push(e.message); }
    try {
      const d = await gql(env, P_SETS, { slug });
      feed.sets = (d.user?.player?.sets?.nodes || []).filter(x => !x.startAt || x.startAt * 1000 > Date.now() - 6 * 3600e3).map(x => ({
        at: x.startAt ? new Date(x.startAt * 1000).toISOString() : '', live: x.state === 2, round: x.fullRoundText || '', tournament: x.event?.tournament?.name || '', event: x.event?.name || '',
        url: tourUrl(x.event?.tournament?.slug), sides: (x.slots || []).map(s => s.entrant?.name || 'TBD') }));
    } catch (e) { errors.push(e.message); }
    try {
      const d = await gql(env, P_UPCOMING, { slug });
      feed.upcoming = (d.user?.tournaments?.nodes || []).map(t => ({ name: t.name, start: day(t.startAt), end: day(t.endAt), city: t.city || '', country: t.countryCode || '', logo: img(t), url: tourUrl(t.slug) }));
    } catch (e) { errors.push(e.message); }
    await env.DB.prepare('INSERT INTO player_feed(player_id,data,updated) VALUES(?,?,?) ON CONFLICT(player_id) DO UPDATE SET data=excluded.data, updated=excluded.updated')
      .bind(p.id, JSON.stringify(feed), feed.updated).run();
    changed++;
  }
  if (errors.length && !changed) throw new Error(errors[0]);
  return { changed, message: `${changed} players${errors.length ? ' · ' + errors[0].slice(0, 120) : ''}` };
}
