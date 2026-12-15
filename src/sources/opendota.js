// OpenDota — https://docs.opendota.com (no key needed). Adds the current map's kill score to live Dota 2 matches.
import { getJson, nowIso, setting, setSetting } from '../util.js';
import { upsertMatch } from '../sync.js';

export async function live(env, ctx) {
  // OpenDota rate-limits shared Cloudflare IPs; back off for 30 minutes after a 429
  const until = await setting(env.DB, 'opendota_backoff', 0);
  if (until > Date.now()) return { changed: 0, message: 'backing off (rate limited)' };
  let games;
  try {
    games = await getJson('https://api.opendota.com/api/live', { headers: { 'user-agent': 'SEF-Tracker/1.0 (Cloudflare Worker)' } });
  } catch (e) {
    if (/ 429$/.test(e.message)) { await setSetting(env.DB, 'opendota_backoff', Date.now() + 30 * 60e3); return { changed: 0, message: 'rate limited, retry in 30 min' }; }
    throw e;
  }
  let changed = 0;
  const seen = [];
  for (const g of games) {
    if (!g.team_name_radiant || !g.team_name_dire) continue;
    const ca = ctx.match(g.team_name_radiant, { provider: 'dota', id: g.team_id_radiant });
    const cb = ctx.match(g.team_name_dire, { provider: 'dota', id: g.team_id_dire });
    if (!ca && !cb) continue;
    seen.push(`opendota:${g.match_id}`);
    const liveMap = { radiant: g.team_name_radiant, dire: g.team_name_dire, kills: [g.radiant_score, g.dire_score], minute: Math.round((g.game_time || 0) / 60), at: nowIso() };
    // attach to an existing live series between these clubs if we have one
    const existing = await env.DB.prepare(`SELECT id FROM matches WHERE game='dota2' AND status='live' AND
      ((a_club=? AND b_club IS ?) OR (a_club IS ? AND b_club=?) OR (a_club IS ? AND b_club=?) OR (a_club=? AND b_club IS ?)) LIMIT 1`)
      .bind(ca?.id ?? null, cb?.id ?? null, ca?.id ?? null, cb?.id ?? null, cb?.id ?? null, ca?.id ?? null, cb?.id ?? null, ca?.id ?? null).first();
    if (existing) {
      await env.DB.prepare("UPDATE matches SET maps=?, updated=? WHERE id=?").bind(JSON.stringify([{ live: liveMap }]), nowIso(), existing.id).run();
      changed++;
    } else {
      changed += await upsertMatch(env, {
        ext: `opendota:${g.match_id}`, game: 'dota2', at: new Date((g.activate_time || Date.now() / 1000) * 1000).toISOString(),
        status: 'live', a: { name: g.team_name_radiant, club: ca?.id }, b: { name: g.team_name_dire, club: cb?.id },
        sa: null, sb: null, stage: 'Live map', maps: [{ live: liveMap }], source: 'opendota',
        url: `https://www.opendota.com/matches/${g.match_id}`,
      });
    }
  }
  // OpenDota-only live maps that disappeared from the live feed are finished
  const placeholders = seen.map(() => '?').join(',') || "''";
  await env.DB.prepare(`UPDATE matches SET status='done', updated=? WHERE source='opendota' AND status='live' AND ext NOT IN (${placeholders})`)
    .bind(nowIso(), ...seen).run();
  return { changed, message: `${games.length} live games` };
}
