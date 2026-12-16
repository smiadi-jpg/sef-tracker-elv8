// Ingests the Liquipedia snapshot that the GitHub Action commits to public/data/liquipedia.json.
// No API key. Works in small steps per cron run so each run stays light.
import { setting, setSetting, nowIso, parseJson, norm } from '../util.js';
import { byWiki } from '../games.js';
import { upsertMatch, upsertTournament, upsertAchievement, addClub, linkClub, rememberId } from '../sync.js';

const lpUrl = (wiki, page) => `https://liquipedia.net/${wiki}/${encodeURI(String(page).replace(/ /g, '_'))}`;
const asset = async (env, path) => {
  if (!env.ASSETS) return null;
  const r = await env.ASSETS.fetch(new Request('https://assets.local/data/lp/' + path));
  if (!r.ok || !(r.headers.get('content-type') || '').includes('json')) return null;
  try { return await r.json(); } catch { return null; }
};

// One small part per cron run (keeps each run within the free plan's CPU budget); progress saved as it goes.
export async function snapshot(env, ctx) {
  const man = await asset(env, 'manifest.json');
  if (!man?.generated) return { changed: 0, message: 'no snapshot yet' };
  let st = (await setting(env.DB, 'lp_snap', null)) || {};
  if (st.generated !== man.generated) st = { generated: man.generated, part: 0, i: 0 };
  if (st.part >= man.parts.length) return { changed: 0, message: `up to date (${man.generated.slice(0, 16)})` };
  const active = new Set((man.active || []).map(norm));
  let changed = 0, n = 0, skipped = 0, kind = '';
  // several parts per run when they are mostly already known; real work stops at a small budget
  for (let hops = 0; hops < 8 && st.part < man.parts.length; hops++) {
    const part = await asset(env, man.parts[st.part]);
    if (!part) { st.part++; st.i = 0; await setSetting(env.DB, 'lp_snap', st); continue; }
    kind = part.kind;
    const max = part.kind === 'teams' ? 12 : part.kind === 'logos' || part.kind === 'photos' ? 150 : part.kind === 'people' ? 15 : 25; // keeps a run well inside the free plan's limits
    if (n >= max) break;
    const fn = { logos: l => logo(env, l), photos: x => photo(env, x), people: x => person(env, ctx, x), teams: t => team(env, ctx, t, active), tournaments: t => tournament(env, ctx, t), matches: m => match(env, ctx, m, man), lobbies: l => lobby(env, ctx, l, man) }[part.kind];
    const keys = part.items.map(x => x._k).filter(Boolean);
    const have = new Map();
    for (let i = 0; i < keys.length; i += 90) {
      const ks = keys.slice(i, i + 90);
      const { results } = await env.DB.prepare(`SELECT k,h FROM lp_hashes WHERE k IN (${ks.map(() => '?').join(',')})`).bind(...ks).all();
      for (const r of results) have.set(r.k, r.h);
    }
    const done = [];
    const flush = async () => {
      const stmts = done.splice(0).map(([k, h]) => env.DB.prepare('INSERT INTO lp_hashes(k,h) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET h=excluded.h').bind(k, h));
      if (stmts.length) await env.DB.batch(stmts);
      await setSetting(env.DB, 'lp_snap', st);
    };
    while (st.i < part.items.length && n < max) {
      const it = part.items[st.i];
      if (it._k && have.get(it._k) === it._h) { st.i++; skipped++; continue; }
      changed += (await fn(it)) || 0;
      if (it._k) done.push([it._k, it._h]);
      st.i++; n++;
      if (n % 5 === 0) await flush();
    }
    if (st.i >= part.items.length) { st.part++; st.i = 0; }
    await flush();
    if (n >= max) break;
  }
  return { changed, message: `${man.generated.slice(0, 16)} · part ${Math.min(st.part + 1, man.parts.length)}/${man.parts.length} (${kind}) · ${st.i} · new ${n} · same ${skipped}` };
}

// a Saudi player from any team: linked to his club when it's a tracked Saudi club, otherwise kept with his team's name
async function person(env, ctx, x) {
  const club = x.team ? ctx.match(x.team) : null;
  const links = JSON.stringify([lpUrl(x.wiki, x.link), ...(x.social || []), ...(x.startgg ? [`https://www.start.gg/user/${x.startgg}`] : [])].slice(0, 9));
  const same = await env.DB.prepare("SELECT id, ids FROM players WHERE lower(handle)=lower(?) AND (game=? OR game='') ORDER BY CASE WHEN club_id IS NULL THEN 1 ELSE 0 END LIMIT 1").bind(x.handle, x.game).first();
  const ids = { ...parseJson(same?.ids, {}), liquipedia: [`${x.wiki}:${x.link}`], ...(x.startgg ? { startgg: x.startgg } : {}) };
  if (same) {
    await env.DB.prepare(`UPDATE players SET nationality='SA', name=COALESCE(NULLIF(name,''),?), team=?, club_id=COALESCE(?,club_id), game=COALESCE(NULLIF(game,''),?),
      photo=CASE WHEN (photo='' OR photo LIKE '/players/%') AND ?<>'' THEN ? ELSE photo END, links=CASE WHEN links='[]' OR links LIKE '["https://liquipedia.net%' THEN ? ELSE links END,
      ids=?, active=1, updated=? WHERE id=?`)
      .bind(x.name || '', club ? '' : x.team || '', club?.id || null, x.game, x.photo || '', x.photo || '', links, JSON.stringify(ids), nowIso(), same.id).run();
    return 0;
  }
  await env.DB.prepare(`INSERT INTO players(id,handle,name,club_id,game,nationality,photo,links,ids,team,active,source,updated) VALUES(?,?,?,?,?,'SA',?,?,?,?,1,?,?) ON CONFLICT(id) DO NOTHING`)
    .bind('p_lp_' + norm(`${x.wiki}${x.handle}`).slice(0, 40), x.handle, x.name || '', club?.id || null, x.game, x.photo || '', links, JSON.stringify(ids), club ? '' : x.team || '', lpUrl(x.wiki, x.link), nowIso()).run();
  return 1;
}

// photo for a known player who is not on a crawled roster; an admin's own photo is never replaced
async function photo(env, x) {
  const r = await env.DB.prepare("UPDATE players SET photo=?, updated=? WHERE lower(handle)=lower(?) AND (game=? OR game='') AND (photo IS NULL OR photo='' OR photo LIKE '/players/%') AND photo IS NOT ?")
    .bind(x.photo, nowIso(), x.handle, x.game, x.photo).run();
  return r.meta?.changes || 0;
}

// team logo cache (any team, Saudi or not); fills matches that are still missing a logo
async function logo(env, l) {
  await env.DB.prepare('INSERT INTO team_logos(k,name,logo) VALUES(?,?,?) ON CONFLICT(k) DO UPDATE SET name=excluded.name, logo=excluded.logo WHERE team_logos.logo NOT LIKE \'/logos/%-mark.png\'').bind(l.k, l.name || '', l.logo).run();
  return 0;
}

// clubs: find by name/aliases, else create; take Liquipedia's logo and links; sync the active roster
async function team(env, ctx, t, active = new Set()) {
  let club = ctx.match(t.name, { provider: 'liquipedia', id: t.page }) || ctx.match(t.page);
  let changed = 0;
  if (!club) {
    if (!t.saudi || t.disbanded || !(active.has(norm(t.name)) || active.has(norm(t.page)))) return 0;
    const id = await addClub(env, { name: t.name, logo: t.logo, links: t.links, ids: { liquipedia: [t.page] }, source: lpUrl(t.wiki, t.page) });
    club = { id, name: t.name, aliases: '[]', ids: JSON.stringify({ liquipedia: [t.page] }), logo: t.logo };
    ctx.clubs.push(club); ctx.add?.(club);
    changed++;
  } else {
    await rememberId(env, club, 'liquipedia', t.page);
    ctx.add?.(club);
    // a correct logo from Liquipedia replaces empty or third-party ones (admins can still set their own /logos/ file)
    if (t.logo && (!club.logo || !club.logo.startsWith('/logos/'))) {
      await env.DB.prepare('UPDATE clubs SET logo=?, updated=? WHERE id=?').bind(t.logo, nowIso(), club.id).run();
      club.logo = t.logo; changed++;
    }
    const links = parseJson((await env.DB.prepare('SELECT links FROM clubs WHERE id=?').bind(club.id).first())?.links, []);
    const merged = [...new Set([...links, ...(t.links || [])])].slice(0, 10);
    if (merged.length !== links.length) await env.DB.prepare('UPDATE clubs SET links=? WHERE id=?').bind(JSON.stringify(merged), club.id).run();
  }
  const game = byWiki(t.wiki);
  const { results: existing } = await env.DB.prepare('SELECT id, lower(handle) AS h FROM players WHERE club_id=? OR club_id IS NULL').bind(club.id).all();
  const byHandle = new Map(existing.map(r => [r.h, r.id]));
  const writes = [];
  for (const p of t.players || []) {
    const pid = 'p_lp_' + norm(`${t.wiki}${p.id}`).slice(0, 40);
    const sameId = byHandle.get(String(p.id).toLowerCase());
    const same = sameId ? { id: sameId } : null;
    const nat = (p.flag || '').slice(0, 2).toUpperCase();
    const photo = p.photo || '';
    if (same && same.id !== pid) {
      writes.push(env.DB.prepare(`UPDATE players SET club_id=?, game=COALESCE(NULLIF(game,''),?), name=COALESCE(NULLIF(?,''),name), role=COALESCE(NULLIF(?,''),role),
        nationality=COALESCE(NULLIF(?,''),nationality), photo=CASE WHEN (photo='' OR photo LIKE '/players/%') AND ?<>'' THEN ? ELSE photo END,
        links=CASE WHEN links='[]' THEN ? ELSE links END, active=1, updated=? WHERE id=?`)
        .bind(club.id, game, p.name || '', p.role || '', nat, photo, photo, JSON.stringify([lpUrl(t.wiki, p.link), ...(p.social || [])].slice(0, 8)), nowIso(), same.id));
    } else {
      // photo/links set by an admin are kept (only filled when empty)
      writes.push(env.DB.prepare(`INSERT INTO players(id,handle,name,club_id,game,role,nationality,photo,links,ids,active,source,updated) VALUES(?,?,?,?,?,?,?,?,?,?,1,'liquipedia',?)
        ON CONFLICT(id) DO UPDATE SET club_id=excluded.club_id, name=COALESCE(NULLIF(excluded.name,''),name), role=excluded.role, nationality=COALESCE(NULLIF(excluded.nationality,''),nationality),
          photo=CASE WHEN (photo='' OR photo LIKE '/players/%') AND excluded.photo<>'' THEN excluded.photo ELSE photo END, links=CASE WHEN links='[]' OR links LIKE '["https://liquipedia.net%' THEN excluded.links ELSE links END, active=1, updated=excluded.updated`)
        .bind(pid, p.id, p.name || '', club.id, game, p.role || '', nat, p.photo || '', JSON.stringify([lpUrl(t.wiki, p.link), ...(p.social || [])].slice(0, 8)), JSON.stringify({ liquipedia: [`${t.wiki}:${p.link}`] }), nowIso()));
    }
  }
  if (writes.length) await env.DB.batch(writes);
  return changed;
}

const statusOf = (s, e) => {
  const today = new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10);
  if (e && e < today) return 'done';
  if (s && s <= today) return 'live';
  return 'upcoming';
};

async function tournament(env, ctx, t) {
  const tid = await upsertTournament(env, {
    ext: `liquipedia:${t.key}`, name: t.name, game: byWiki(t.wiki), tier: t.tier ? `Tier ${t.tier}` : '',
    start: t.sdate, end: t.edate, venue: t.location || (t.type === 'Online' ? 'Online' : ''), prize: t.prize, format: t.organizer || '',
    logo: t.logo || '', image: t.cover || '', status: statusOf(t.sdate, t.edate), source: 'liquipedia', url: lpUrl(t.wiki, t.page),
  });
  let changed = 0;
  for (const s of t.saudi || []) {
    const club = ctx.match(s.name, { provider: 'liquipedia', id: s.name });
    if (!club) continue;
    if (statusOf(t.sdate, t.edate) !== 'done' && (await env.DB.prepare("SELECT 1 FROM clubs WHERE id=? AND status='inactive'").bind(club.id).first())) continue; // closed club: not in upcoming events
    await linkClub(env, tid, club.id, { placement: s.place, prize: s.prize, roster: s.roster });
    const first = parseInt(s.place, 10);
    if (first && first <= 4 && t.edate && statusOf(t.sdate, t.edate) === 'done') {
      changed += await upsertAchievement(env, {
        ext: `liquipedia:${t.key}:${club.id}`, club: club.id, tournamentId: tid, title: t.name, game: byWiki(t.wiki),
        placement: s.place, prize: s.prize, date: t.edate, source: 'liquipedia', url: lpUrl(t.wiki, t.page),
      });
    }
  }
  return changed;
}

// battle royale lobby: Saudi teams' rank / points / kills, the top 3, and per-game placements
async function lobby(env, ctx, l, man) {
  const logos = man.logos || {}, names = man.names || {};
  const sides = l.saudi.map(x => { const c = ctx.match(x.name, { provider: 'liquipedia', id: x.name }); return { ...x, name: c ? c.name : names[norm(x.name)] || x.name, club: c?.id || null, logo: c?.logo || logos[norm(x.name)] || '' }; });
  if (!sides.some(x => x.club)) return 0;
  const t = await env.DB.prepare('SELECT id, game FROM tournaments WHERE ext=?').bind(`liquipedia:${l.tournament}`).first();
  const status = l.finished ? 'done' : Date.parse(l.date) <= Date.now() ? 'live' : 'upcoming';
  const top = l.top.map(x => { const c = ctx.match(x.name); return { name: c ? c.name : names[norm(x.name)] || x.name, logo: c?.logo || logos[norm(x.name)] || '', club: c?.id || null, points: x.points }; });
  const data = JSON.stringify({ saudi: sides, top, maps: l.maps, url: lpUrl(l.wiki, l.page) });
  const clubs = sides.map(x => x.club).filter(Boolean).join(',');
  await env.DB.prepare(`INSERT INTO lobbies(id,tournament_id,game,title,at,end_at,status,games,played,teams,clubs,data,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET tournament_id=excluded.tournament_id, game=excluded.game, title=excluded.title, at=excluded.at, end_at=excluded.end_at, status=excluded.status,
      games=excluded.games, played=excluded.played, teams=excluded.teams, clubs=excluded.clubs, data=excluded.data, updated=excluded.updated`)
    .bind(`liquipedia:${l.id}`, t?.id || null, t?.game || byWiki(l.wiki), l.title, l.date, l.end || l.date, status, l.games, l.played, l.teamCount, clubs, data, nowIso()).run();
  for (const c of sides.filter(x => x.club)) if (t?.id) await linkClub(env, t.id, c.club, {});
  return 1;
}

async function match(env, ctx, m, man) {
  const logos = man.logos || {}, names = man.names || {};
  const side = async o => {
    if (o.solo) { // individual games: player photo, else his club's logo, else his flag
      const p = await env.DB.prepare('SELECT p.photo, p.club_id, p.nationality, c.logo FROM players p LEFT JOIN clubs c ON c.id=p.club_id WHERE lower(p.handle)=lower(?) LIMIT 1').bind(o.name).first();
      const flag = (o.flag || p?.nationality || '').toLowerCase();
      return { name: o.name, club: p?.club_id || null, logo: p?.photo || p?.logo || '', flag, saudi: flag === 'sa' };
    }
    const club = ctx.match(o.name, { provider: 'liquipedia', id: o.name });
    return { name: club ? club.name : names[norm(o.name)] || o.name, club: club?.id || null, logo: logos[norm(o.name)] || club?.logo || '' };
  };
  const [a, b] = [await side(m.opp[0]), await side(m.opp[1])];
  if (!a.club && !b.club && !a.saudi && !b.saudi) return 0;
  const t = await env.DB.prepare('SELECT id FROM tournaments WHERE ext=?').bind(`liquipedia:${m.tournament}`).first();
  const started = Date.parse(m.date) <= Date.now();
  const status = m.finished ? 'done' : started && Date.now() - Date.parse(m.date) < 8 * 3600e3 ? 'live' : started ? 'done' : 'upcoming';
  return upsertMatch(env, {
    ext: `liquipedia:${m.id}`, tournamentId: t?.id || null, game: byWiki(m.wiki), at: m.date, status, a, b,
    sa: status === 'upcoming' ? null : m.opp[0].score, sb: status === 'upcoming' ? null : m.opp[1].score, bestOf: m.bestof,
    stage: (m.page.split('/').pop() || '').replace(/_/g, ' '), stream: m.stream || '',
    maps: (m.maps || []).map(x => ({ map: x.map, a: x.s1, b: x.s2, winner: x.winner === '1' ? 'a' : x.winner === '2' ? 'b' : '' })),
    source: 'liquipedia', url: lpUrl(m.wiki, m.page),
  });
}
