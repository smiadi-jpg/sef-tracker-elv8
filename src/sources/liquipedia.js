// LiquipediaDB API v3 — https://api.liquipedia.net/documentation
// Secret: LIQUIPEDIA_KEY (requested from Liquipedia; data is CC-BY-SA 3.0, credit shown in the footer).
// Their rules: identify ourselves (CONTACT var), cache, stay within plan limits. A handful of calls per run.
import { getJson, toIso, setting, setSetting, nowIso } from '../util.js';
import { WIKIS, byWiki } from '../games.js';
import { upsertMatch, upsertTournament, upsertAchievement, addClub, linkClub } from '../sync.js';

const API = 'https://api.liquipedia.net/api/v3';

async function lpdb(env, table, params) {
  const q = new URLSearchParams({ limit: '200', ...params });
  const ua = `SEF-Tracker/1.0 (${env.PUBLIC_URL || 'cloudflare worker'}; ${env.CONTACT || 'contact via site'})`;
  const r = await getJson(`${API}/${table}?${q}`, {
    headers: { authorization: `Apikey ${env.LIQUIPEDIA_KEY}`, 'user-agent': ua, 'accept-encoding': 'gzip' },
  }, 20000);
  if (r.error?.length) throw new Error(`liquipedia ${table}: ${r.error.join('; ')}`.slice(0, 200));
  return r.result || [];
}

const orNames = names => '(' + names.map(n => `[[opponent::${n}]]`).join(' OR ') + ')';
const chunks = (a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
const pageUrl = (wiki, page) => `https://liquipedia.net/${wiki}/${encodeURI(page || '')}`;
const money = v => (v ? `$${(+v).toLocaleString('en-US')}` : '');

async function ensureTournament(env, wiki, page, name) {
  return upsertTournament(env, {
    ext: `liquipedia:${wiki}:${page}`, name: name || String(page).replace(/_/g, ' '), game: byWiki(wiki),
    source: 'liquipedia', url: pageUrl(wiki, page),
  });
}

// wikis with Saudi matches live/soon first, then rotate through the rest
async function pickWikis(env, max = 3) {
  const soon = await env.DB.prepare(`SELECT DISTINCT ext FROM matches WHERE source='liquipedia' AND status IN ('live','upcoming') AND at BETWEEN ? AND ?`)
    .bind(new Date(Date.now() - 6 * 3600e3).toISOString(), new Date(Date.now() + 3 * 3600e3).toISOString()).all();
  const hot = [...new Set(soon.results.map(r => r.ext.split(':')[1]))].filter(w => WIKIS.includes(w));
  let i = (await setting(env.DB, 'lp_rotation', 0)) || 0;
  const picked = hot.slice(0, max - 1);
  while (picked.length < max) { const w = WIKIS[i++ % WIKIS.length]; if (!picked.includes(w)) picked.push(w); }
  await setSetting(env.DB, 'lp_rotation', i % WIKIS.length);
  return picked;
}

export async function matches(env, ctx) {
  const names = [...new Set(ctx.saudiNames())];
  const from = new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 10);
  const to = new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10);
  let changed = 0, seen = 0;
  const wikis = await pickWikis(env);
  for (const wiki of wikis) {
    for (const group of chunks(names, 25)) {
      const rows = await lpdb(env, 'match', {
        wiki,
        conditions: `${orNames(group)} AND [[date::>${from}]] AND [[date::<${to}]]`,
        query: 'match2id,date,dateexact,finished,winner,bestof,tournament,parent,pagename,stream,match2opponents,section',
        order: 'date ASC',
      });
      seen += rows.length;
      for (const m of rows) {
        const [oa, ob] = m.match2opponents || [];
        if (!oa?.name || !ob?.name) continue;
        const ca = ctx.match(oa.name, { provider: 'liquipedia', id: oa.name }), cb = ctx.match(ob.name, { provider: 'liquipedia', id: ob.name });
        if (!ca && !cb) continue;
        const tid = await ensureTournament(env, wiki, m.parent || m.pagename, m.tournament);
        const at = toIso(m.date);
        const started = at && Date.parse(at) <= Date.now();
        const num = s => (s === '' || s == null || +s < 0 ? null : +s);
        const logo = o => o.teamtemplate?.imagedarkurl || o.teamtemplate?.imageurl || '';
        changed += await upsertMatch(env, {
          ext: `liquipedia:${wiki}:${m.match2id}`, tournamentId: tid, game: byWiki(wiki), at,
          status: +m.finished ? 'done' : started ? 'live' : 'upcoming',
          a: { name: oa.teamtemplate?.name || oa.name, club: ca?.id, logo: logo(oa) },
          b: { name: ob.teamtemplate?.name || ob.name, club: cb?.id, logo: logo(ob) },
          sa: started || +m.finished ? num(oa.score) : null, sb: started || +m.finished ? num(ob.score) : null,
          bestOf: +m.bestof || null, stage: (m.section || '').replace(/_/g, ' '),
          stream: m.stream?.twitch ? `https://twitch.tv/${m.stream.twitch}` : m.stream?.youtube ? `https://youtube.com/${m.stream.youtube}` : '',
          source: 'liquipedia', url: pageUrl(wiki, m.pagename),
        });
      }
    }
  }
  await fillTournamentDetails(env, 2);
  return { changed, message: `${wikis.join(',')}: ${seen} rows` };
}

async function fillTournamentDetails(env, max) {
  const { results } = await env.DB.prepare("SELECT id,ext FROM tournaments WHERE source='liquipedia' AND start_date='' AND locked=0 LIMIT ?").bind(max).all();
  for (const t of results) {
    const [, wiki, ...rest] = t.ext.split(':'); const page = rest.join(':');
    const [d] = await lpdb(env, 'tournament', {
      wiki, conditions: `[[pagename::${page}]]`,
      query: 'name,startdate,enddate,prizepool,liquipediatier,location,iconurl,icondarkurl,bannerurl,type', limit: '1',
    });
    if (!d) { await env.DB.prepare("UPDATE tournaments SET start_date='-' WHERE id=?").bind(t.id).run(); continue; }
    await env.DB.prepare(`UPDATE tournaments SET name=?,start_date=?,end_date=?,prize=?,tier=?,venue=?,logo=COALESCE(NULLIF(?,''),logo),image=COALESCE(NULLIF(?,''),image),format=?,updated=? WHERE id=?`)
      .bind(d.name || page, (d.startdate || '').slice(0, 10), (d.enddate || '').slice(0, 10), money(d.prizepool),
        d.liquipediatier ? `Tier ${d.liquipediatier}` : '', d.location || (d.type === 'Online' ? 'Online' : ''), d.icondarkurl || d.iconurl || '',
        d.bannerurl || '', d.type || '', nowIso(), t.id).run();
  }
}

// every 3h: top-4 finishes for Saudi clubs -> achievements (one wiki per run)
export async function placements(env, ctx) {
  const names = [...new Set(ctx.clubs.map(c => c.name))];
  const since = `${new Date().getUTCFullYear() - 1}-01-01`;
  const idx = ((await setting(env.DB, 'lp_place_rot', 0)) || 0) % WIKIS.length;
  const wiki = WIKIS[idx];
  await setSetting(env.DB, 'lp_place_rot', (idx + 1) % WIKIS.length);
  let changed = 0;
  for (const group of chunks(names, 25)) {
    const rows = await lpdb(env, 'placement', {
      wiki,
      conditions: '(' + group.map(n => `[[opponentname::${n}]]`).join(' OR ') + `) AND [[date::>${since}]]`,
      query: 'opponentname,placement,prizemoney,date,tournament,parent,pagename,liquipediatier',
    });
    for (const p of rows) {
      const place = String(p.placement || '');
      const first = parseInt(place, 10);
      if (!first || first > 4) continue;
      const club = ctx.match(p.opponentname, { provider: 'liquipedia', id: p.opponentname });
      if (!club) continue;
      const tid = await ensureTournament(env, wiki, p.parent || p.pagename, p.tournament);
      await linkClub(env, tid, club.id, { placement: place, prize: money(p.prizemoney) });
      changed += await upsertAchievement(env, {
        ext: `liquipedia:${wiki}:${p.pagename}:${p.opponentname}`, club: club.id, tournamentId: tid, title: p.tournament,
        game: byWiki(wiki), placement: place, prize: money(p.prizemoney),
        date: (p.date || '').slice(0, 10), source: 'liquipedia', url: pageUrl(wiki, p.pagename),
      });
    }
  }
  return { changed, message: wiki };
}

// daily: active teams located in Saudi Arabia that we don't know yet (one wiki per run)
export async function discover(env, ctx) {
  const idx = ((await setting(env.DB, 'lp_disc_rot', 0)) || 0) % WIKIS.length;
  const wiki = WIKIS[idx];
  await setSetting(env.DB, 'lp_disc_rot', (idx + 1) % WIKIS.length);
  const rows = await lpdb(env, 'team', {
    wiki, conditions: '[[location::Saudi Arabia]] AND [[status::active]]', query: 'name,pagename,logodarkurl,logourl,links',
  });
  let added = 0;
  for (const t of rows) {
    if (ctx.match(t.name)) continue;
    await addClub(env, {
      name: t.name, logo: t.logodarkurl || t.logourl || '', ids: { liquipedia: [String(t.pagename).replace(/_/g, ' ')] },
      links: Object.values(t.links || {}).filter(x => /^https?:/.test(x)).slice(0, 6), source: pageUrl(wiki, t.pagename),
    });
    added++;
  }
  return { changed: added, message: `${wiki}: ${rows.length} SA teams, ${added} new` };
}
