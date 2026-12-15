// FACEIT Data API v4 — https://docs.faceit.com/docs/data-api/data
// Secret: FACEIT_KEY (free server-side key from developers.faceit.com).
// Follows the championships an admin adds under "Tracking" (id: faceit:<championship-id>), e.g. ESL Saudi Challenge.
import { getJson, toIso } from '../util.js';
import { guessGame } from '../games.js';
import { upsertTournament, upsertMatch } from '../sync.js';

const API = 'https://open.faceit.com/data/v4';
const get = (env, p) => getJson(API + p, { headers: { authorization: `Bearer ${env.FACEIT_KEY}` } });
const STATUS = { SCHEDULED: 'upcoming', CONFIGURING: 'live', READY: 'live', ONGOING: 'live', FINISHED: 'done', CANCELLED: 'cancelled', ABORTED: 'cancelled' };

export async function tracked(env, ctx) {
  const list = ctx.tracked.filter(t => t.id.startsWith('faceit:'));
  let changed = 0;
  for (const tr of list.slice(0, 5)) {
    const id = tr.id.slice(7);
    const c = await get(env, `/championships/${id}`);
    const tid = await upsertTournament(env, {
      ext: `faceit:${id}`, name: c.name, game: guessGame(c.game_id || c.game_data?.name || tr.game),
      start: c.championship_start ? toIso(c.championship_start).slice(0, 10) : '', logo: c.avatar || '', image: c.cover_image || '',
      status: c.status === 'finished' ? 'done' : c.status === 'started' ? 'live' : 'upcoming',
      prize: c.total_prizes ? String(c.total_prizes) : '', source: 'faceit', url: (c.faceit_url || '').replace('{lang}', 'en'),
    });
    for (const type of ['ongoing', 'upcoming', 'past']) {
      const r = await get(env, `/championships/${id}/matches?type=${type}&limit=100`);
      for (const m of r.items || []) {
        const f1 = m.teams?.faction1, f2 = m.teams?.faction2;
        if (!f1?.name || !f2?.name) continue;
        const ca = ctx.match(f1.name), cb = ctx.match(f2.name);
        const sc = m.results?.score || {};
        changed += await upsertMatch(env, {
          ext: `faceit:${m.match_id}`, tournamentId: tid, game: guessGame(m.game),
          at: toIso(m.started_at || m.scheduled_at || m.configured_at), status: STATUS[m.status] || 'upcoming',
          a: { name: f1.name, club: ca?.id, logo: f1.avatar }, b: { name: f2.name, club: cb?.id, logo: f2.avatar },
          sa: sc.faction1 ?? null, sb: sc.faction2 ?? null, bestOf: m.best_of || null,
          stage: m.round ? `Round ${m.round}` : (m.group ? `Group ${m.group}` : ''), source: 'faceit',
          url: (m.faceit_url || '').replace('{lang}', 'en'),
        });
      }
    }
  }
  return { changed, message: `${list.length} tracked` };
}
