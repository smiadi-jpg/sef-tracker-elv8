// Liquipedia crawler — runs on GitHub Actions, no API key.
// Uses only Liquipedia's public MediaWiki API (api.php), within their published rules:
// an identifying User-Agent, gzip, and at least 2 seconds between requests (we never use action=parse).
// Data is CC-BY-SA 3.0 — the platform credits Liquipedia on every page.
//
//   node scripts/liquipedia/crawl.mjs --full    daily: find Saudi teams, rosters, logos, their tournaments
//   node scripts/liquipedia/crawl.mjs           hourly: refresh matches/results of active tournaments
//
// Output: public/data/liquipedia.json (+ logos in public/logos/). The Worker ingests it on its next cron run.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { WIKIS, GAMES } from '../../src/games.js';
import { parseTemplates, field, cleanText, parseLpDate, isoDay } from './wikitext.mjs';

const FULL = process.argv.includes('--full');
// national teams and nations events are not club competitions
const COUNTRIES = new Set('afghanistan|albania|algeria|argentina|armenia|australia|austria|azerbaijan|bahrain|bangladesh|belarus|belgium|bolivia|bosnia and herzegovina|brazil|bulgaria|cambodia|canada|chile|china|colombia|croatia|cyprus|czechia|czech republic|denmark|ecuador|egypt|england|estonia|finland|france|georgia|germany|ghana|greece|hong kong|hungary|iceland|india|indonesia|iran|iraq|ireland|israel|italy|japan|jordan|kazakhstan|kenya|korea|south korea|kosovo|kuwait|kyrgyzstan|latvia|lebanon|libya|lithuania|luxembourg|macau|malaysia|malta|mexico|moldova|mongolia|montenegro|morocco|myanmar|nepal|netherlands|new zealand|nigeria|north macedonia|norway|oman|pakistan|palestine|panama|paraguay|peru|philippines|poland|portugal|puerto rico|qatar|romania|russia|saudi arabia|scotland|serbia|singapore|slovakia|slovenia|south africa|spain|sri lanka|sudan|sweden|switzerland|syria|taiwan|chinese taipei|tajikistan|thailand|tunisia|turkey|türkiye|ukraine|united arab emirates|uae|united kingdom|united states|usa|uruguay|uzbekistan|venezuela|vietnam|wales|yemen'.split('|'));
const isCountry = n => { const k = String(n || '').toLowerCase().replace(/_/g, ' ').replace(/\s*\(.*\)$/, '').trim(); return COUNTRIES.has(k) || /^(saudi arabia|team saudi|ksa national)/.test(k); };
// listings that are not competitions: partner/franchise programs, rankings, point tables, transfers
const NOT_EVENT = /\b(partner(ship)? program|franchise|circuit points|pro points|points? (standings|rankings?|table)|rankings?|power rankings|transfer window|transfers|draft|season pass|player of the year|awards?)\b/i;
const NATIONS_EVENT = /\b(nations?|national|olympics?|olympic esports|asian games|arab games|gulf|gcc games|iesf|world esports championship|fifae world cup|enations|countries|islamic solidarity|asian indoor|sea games|world cyber games|overwatch world cup|rocket league world cup)\b/i;
const OUT = 'public/data/liquipedia.json'; // legacy single file (read once for migration)
const STATE = 'scripts/liquipedia/state.json'; // crawler memory, not deployed
const PARTS = 'public/data/lp';                 // small files the Worker ingests, only what changed
const LOGOS = 'public/logos';
const UA = 'SEF-Tracker/1.0 (Saudi Esports Federation x elv8 club tracker; https://sef-tracker-elv8.s-miadi.workers.dev; runs on GitHub Actions)';
const GAP_MS = 3000; // Liquipedia asks for >= 2s; we stay well above it
const MAX_MINUTES = FULL ? 34 : 7;
const started = Date.now();
const known = JSON.parse(readFileSync(new URL('./known-clubs.json', import.meta.url)));
const prev = existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : { teams: [], tournaments: [], matches: [] };
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));
let blocked = false; // set when Liquipedia keeps refusing: stop politely, save what we have
const timeUp = () => blocked || Date.now() - started > MAX_MINUTES * 60e3;
let last = 0, calls = 0;

let failures = 0;
async function http(url, { binary = false } = {}) {
  if (blocked) throw new Error('stopped: Liquipedia is rate limiting');
  for (let attempt = 1; attempt <= 3; attempt++) {
    const wait = last + GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    last = Date.now(); calls++;
    let r;
    try { r = await fetch(url, { headers: { 'user-agent': UA, 'accept-encoding': 'gzip' } }); } catch (e) { log('network', e.message); await sleep(20000 * attempt); continue; }
    if (r.status === 429 || r.status >= 500) {
      const ra = +r.headers.get('retry-after') || 0;
      log('retry', r.status, ra ? `retry-after ${ra}s` : '', url.slice(0, 100));
      await sleep(Math.max(ra * 1000, 60000 * attempt));
      continue;
    }
    if (!r.ok) throw new Error(`${r.status} ${url.slice(0, 160)}`);
    failures = 0;
    return binary ? { buf: Buffer.from(await r.arrayBuffer()), type: r.headers.get('content-type') || '' } : r.json();
  }
  if (++failures >= 2) { blocked = true; log('Liquipedia keeps refusing — stopping this run and saving progress'); }
  throw new Error('gave up ' + url.slice(0, 160));
}
const api = async (wiki, params) => {
  try { return await http(`https://liquipedia.net/${wiki}/api.php?` + new URLSearchParams({ format: 'json', formatversion: '2', ...params })); }
  catch (e) { log('skip', wiki, e.message.slice(0, 120)); return {}; }
};
const norm = s => String(s || '').toLowerCase().replace(/_/g, ' ').replace(/\b(team|esports?|gaming|club)\b/g, '').replace(/[^a-z0-9؀-ۿ]+/g, '');
const chunks = (a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

// Rendered page (action=parse). Liquipedia allows one parse request per 30 seconds, so these have their own pace.
let lastParse = 0;
async function parsePage(wiki, page) {
  const wait = lastParse + 31000 - Date.now();
  if (wait > 0) await sleep(wait);
  lastParse = Date.now();
  const r = await api(wiki, { action: 'parse', page, prop: 'text', disablelimitreport: '1' });
  return r.parse?.text || '';
}
const unhtml = s => s.replace(/<sup[\s\S]*?<\/sup>/g, '').replace(/<[^>]+>/g, '').replace(/&#160;|&nbsp;/g, ' ').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();
// active players from the rendered "Active" roster table (pages that use {{ActiveSquadAuto}})
function rosterFromHtml(html, wiki) {
  const a = html.search(/id="Active"/i); if (a < 0) return [];
  const rest = html.slice(a);
  const end = rest.slice(10).search(/id="(Former|Inactive|Organization|Staff|Results)/i);
  const sec = end > 0 ? rest.slice(0, end + 10) : rest;
  const out = [];
  for (const table of sec.split(/<table/).slice(1)) {
    const heads = [...table.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/g)].map(x => unhtml(x[1]).toLowerCase());
    const col = re => heads.findIndex(h => re.test(h));
    const iName = col(/^name$/), iRole = col(/^(role|position)$/);
    for (const row of table.split(/<tr/).slice(1)) {
      const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(x => x[1]);
      if (!cells.length) continue;
      const link = cells[0].match(new RegExp(`<a href="/${wiki}/([^"#?]+)"[^>]*title="([^"]+)"[^>]*>([\\s\\S]*?)</a>`));
      if (!link) continue;
      const flag = (cells[0].match(/\/([A-Za-z]{2})_hd\.png/) || [])[1] || '';
      const role = iRole >= 0 && cells[iRole] ? unhtml(cells[iRole]) : '';
      if (/coach|manager|analyst|owner|ceo|director|staff/i.test(role)) continue;
      out.push({ id: unhtml(link[3]), name: iName >= 0 && cells[iName] ? unhtml(cells[iName]) : '', flag: flag.toLowerCase(), role, link: link[2] });
    }
  }
  return out;
}
// placements from the rendered prize pool (pages whose prize pool is filled from the bracket: import=true)
function placementsFromHtml(html) {
  const out = [];
  for (const tb of html.split(/<table[^>]*prizepooltable-placement/).slice(1)) {
    const table = tb.slice(0, tb.indexOf('</table>'));
    let place = '', groupPrize = '';
    for (const row of table.split('<tr').slice(1)) {
      const pc = row.match(/prizepooltable-place[^>]*>([\s\S]*?)<\/td>/);
      if (pc) { place = unhtml(pc[1]).replace(/\s+/g, '').replace(/(st|nd|rd|th)/g, ''); groupPrize = ''; }
      const names = [...row.matchAll(/class="name"[^>]*>\s*<a [^>]*title="([^"]+)"/g)].map(x => x[1]);
      const own = (row.match(/>\s*\$\s?([\d,]+)\s*</) || [])[1];
      if (own) groupPrize = own;
      const prize = own || groupPrize;
      for (const n of names) if (place) out.push({ name: n, place, prize: prize ? `$${prize}` : '' });
    }
  }
  return out;
}
const ppDone = prev.ppDone || {}; // pages whose rendered prize pool was read after the event ended
async function renderedPlacements(max) {
  const since = isoDay(new Date(Date.now() - 30 * 864e5)), today = isoDay(new Date());
  const todo = tournaments.filter(t => t.saudi.some(x => !x.place) && t.edate && t.edate >= since && t.edate <= today && !ppDone[t.key])
    .sort((a, b) => b.edate.localeCompare(a.edate)).slice(0, max); // most recent first
  let n = 0;
  for (const t of todo) {
    if (timeUp()) break;
    const html = await parsePage(t.wiki, t.page);
    if (!html) continue;
    const pl = placementsFromHtml(html);
    for (const x of t.saudi) { const hit = pl.find(p => norm(p.name) === norm(x.name)); if (hit) { x.place = hit.place; x.prize = x.prize || hit.prize; n++; } }
    if (pl.length) ppDone[t.key] = new Date().toISOString();
  }
  log('rendered placements', todo.length, 'events ·', n, 'Saudi placements');
}
const autoRoster = prev.autoRoster || {}; // 'wiki:page' -> { at, players }
async function readAutoRosters(teams, max) {
  const fresh = t => autoRoster[`${t.wiki}:${t.page}`] && Date.now() - Date.parse(autoRoster[`${t.wiki}:${t.page}`].at) < 3 * 864e5;
  const todo = teams.filter(t => !t.disbanded && !t.players.length && !fresh(t)).slice(0, max);
  for (const t of todo) {
    if (timeUp()) break;
    const html = await parsePage(t.wiki, t.page);
    if (!html) continue;
    autoRoster[`${t.wiki}:${t.page}`] = { at: new Date().toISOString(), players: rosterFromHtml(html, t.wiki) };
  }
  // still empty (Liquipedia's own roster table is blank): players whose page names this club as their current team
  for (const t of todo) {
    const k = `${t.wiki}:${t.page}`;
    if (timeUp() || autoRoster[k]?.players.length) continue;
    const bl = await api(t.wiki, { action: 'query', list: 'backlinks', bltitle: t.page, blnamespace: '0', bllimit: '500', blfilterredir: 'nonredirects' });
    const cands = (bl.query?.backlinks || []).map(x => x.title).filter(x => !x.includes('/') && !/\b(19|20)\d\d\b/.test(x)).slice(0, 240);
    const found = [];
    for (const group of chunks(cands, 15)) {
      if (timeUp()) break;
      const r = await api(t.wiki, { action: 'query', prop: 'revisions', rvprop: 'content', rvslots: 'main', titles: group.join('|') });
      for (const pg of r.query?.pages || []) {
        const box = parseTemplates(pg.revisions?.[0]?.slots?.main?.content || '', /^Infobox player$/i)[0]; if (!box) continue;
        const team = cleanText(field(box, 'team')), status = cleanText(field(box, 'status'));
        if (/retired|inactive|banned|deceased/i.test(status)) continue;
        if (norm(team) !== norm(t.page) && norm(team) !== norm(t.name)) continue;
        if (/coach|manager|analyst|caster|host|owner/i.test(cleanText(field(box, 'roles') || field(box, 'role') || ''))) continue;
        found.push({ id: cleanText(field(box, 'id')) || pg.title, name: cleanText(field(box, 'romanized_name') || field(box, 'name')), flag: '', country: cleanText(field(box, 'country')), role: '', link: pg.title });
      }
    }
    if (found.length) autoRoster[k] = { at: new Date().toISOString(), players: found, via: 'backlinks' };
  }
  let n = 0;
  for (const t of teams) if (!t.players.length && autoRoster[`${t.wiki}:${t.page}`]?.players.length) { t.players = autoRoster[`${t.wiki}:${t.page}`].players.map(p => ({ ...p })); n++; }
  log('auto rosters', todo.length, 'pages read ·', n, 'teams filled');
  return teams.filter(t => autoRoster[`${t.wiki}:${t.page}`]?.players.length && t.players === t.players);
}

// ---- 1. Saudi teams per wiki (category + titles of clubs we already know)
async function discover() {
  const probe = [...new Set(known.map(c => c.name).filter(n => n.length > 3))];
  const teams = [];
  for (const wiki of WIKIS) {
    if (timeUp()) break;
    const titles = new Set();
    for (const cat of ['Category:Saudi Arabian Teams', 'Category:Teams based in Saudi Arabia']) {
      try {
        const r = await api(wiki, { action: 'query', list: 'categorymembers', cmtitle: cat, cmnamespace: '0', cmlimit: '500' });
        for (const m of r.query?.categorymembers || []) titles.add(m.title);
      } catch (e) { log(wiki, cat, e.message); }
    }
    // known clubs that may not be categorised on this wiki
    for (const group of chunks(probe, 50)) {
      const r = await api(wiki, { action: 'query', titles: group.join('|'), redirects: '1' });
      for (const p of r.query?.pages || []) if (!p.missing && p.ns === 0) titles.add(p.title);
    }
    if (titles.size) log(wiki, titles.size, 'Saudi team pages');
    for (const t of titles) teams.push({ wiki, page: t });
  }
  return teams;
}

// ---- 2. Team pages: infobox (logo, links, location) + active roster
async function readTeams(teams) {
  const byWiki = Object.groupBy(teams, t => t.wiki);
  const out = [];
  for (const [wiki, list] of Object.entries(byWiki)) {
    for (const group of chunks(list, 20)) {
      if (timeUp()) return out;
      const r = await api(wiki, { action: 'query', prop: 'revisions', rvprop: 'content', rvslots: 'main', titles: group.map(t => t.page).join('|'), redirects: '1' });
      for (const p of r.query?.pages || []) {
        const text = p.revisions?.[0]?.slots?.main?.content || '';
        const box = parseTemplates(text, /^Infobox team$/i)[0];
        if (!box) continue;
        const location = [field(box, 'location'), field(box, 'location2'), field(box, 'country')].map(cleanText).join(' ');
        const saudi = /saudi|\bsa\b|\bksa\b|riyadh|jeddah|dammam/i.test(location) || /Category:Saudi Arabian Teams/.test(text);
        const disbanded = !!cleanText(field(box, 'disbanded'));
        const players = [];
        // active squads only: {{Squad|status=active ...}} / {{ActiveSquadAuto ...}}, rows are {{Person}} / {{SquadAutoRow}} / {{SquadPlayer}}
        const squads = parseTemplates(text, /^(Squad|ActiveSquadAuto|ActiveSquad)$/i)
          .filter(q => !/former|inactive|organi[sz]ation|staff/i.test(cleanText(field(q, 'status')) + cleanText(field(q, 'type'))));
        const rows = squads.flatMap(q => parseTemplates(q.raw.slice(2), /^(Person|SquadAutoRow|SquadPlayer|Squad player|Squad\/Player)$/i));
        for (const sp of rows) {
          if (cleanText(field(sp, 'leavedate')) || cleanText(field(sp, 'inactivedate'))) continue;
          if (/coach|manager|analyst|ceo|founder|owner|director|head of/i.test(cleanText(field(sp, 'role') || field(sp, 'position')))) continue;
          const id = cleanText(field(sp, 'id') || field(sp, '1'));
          if (!id) continue;
          players.push({ id, name: cleanText(field(sp, 'name')), flag: cleanText(field(sp, 'flag')).toLowerCase(), role: cleanText(field(sp, 'role') || field(sp, 'position')), link: cleanText(field(sp, 'link')) || id });
        }
        const links = ['website', 'twitter', 'instagram', 'youtube', 'twitch', 'tiktok', 'facebook'].map(k => {
          const v = cleanText(field(box, k)); if (!v) return null;
          if (/^https?:/.test(v)) return v;
          return { website: `https://${v}`, twitter: `https://x.com/${v}`, instagram: `https://instagram.com/${v}`, youtube: `https://youtube.com/${v}`, twitch: `https://twitch.tv/${v}`, tiktok: `https://tiktok.com/@${v}`, facebook: `https://facebook.com/${v}` }[k];
        }).filter(Boolean);
        const uniq = [...new Map(players.map(x => [x.id.toLowerCase(), x])).values()];
        players.length = 0; players.push(...uniq);
        out.push({
          wiki, page: p.title, name: cleanText(field(box, 'name')) || p.title, saudi, disbanded, location: location.trim(),
          image: cleanText(field(box, 'imagedark') || field(box, 'image')), links, players: players.slice(0, 30),
        });
      }
    }
  }
  return out;
}

// ---- 3. Logos: file URL via imageinfo, downloaded once into public/logos/
async function fetchLogos(items) {
  if (!existsSync(LOGOS)) mkdirSync(LOGOS, { recursive: true });
  const need = items.filter(i => i.image && !existsSync(`${LOGOS}/${slugFile(i.image)}`));
  for (const group of chunks(need, 40)) {
    if (timeUp()) break;
    let r = {}; try { r = await http(`https://liquipedia.net/commons/api.php?` + new URLSearchParams({ format: 'json', formatversion: '2', action: 'query', prop: 'imageinfo', iiprop: 'url', iiurlwidth: '256', titles: group.map(i => 'File:' + i.image).join('|') })); } catch (e) { log('logos', e.message.slice(0, 80)); break; }
    const urls = Object.fromEntries((r.query?.pages || []).map(p => [p.title.replace(/^File:/, '').replace(/_/g, ' '), p.imageinfo?.[0]?.thumburl || p.imageinfo?.[0]?.url]));
    for (const i of group) {
      const u = urls[i.image.replace(/_/g, ' ')];
      if (!u || timeUp()) continue;
      try {
        const { buf, type } = await http(u, { binary: true });
        if (!/^image\//.test(type) || buf.length > 600_000) continue;
        writeFileSync(`${LOGOS}/${slugFile(i.image)}`, buf);
      } catch (e) { log('logo', i.image, e.message); }
    }
  }
  for (const i of items) i.logo = i.image && existsSync(`${LOGOS}/${slugFile(i.image)}`) ? `/logos/${slugFile(i.image)}` : '';
}
// player photos are saved large and then face-cropped (scripts/liquipedia/facecrop.py); "hd-" marks the new set
const photoFile = name => 'hd-' + slugFile(name);
function slugFile(name) {
  const ext = (name.match(/\.(png|jpe?g|svg|webp|gif)$/i)?.[1] || 'png').toLowerCase();
  return createHash('sha1').update(name).digest('hex').slice(0, 16) + '.' + (ext === 'svg' ? 'png' : ext); // svg files are fetched as png thumbnails
}

// ---- 3d. Game logos (from each wiki's Module:Info), saved once in public/games.json
async function gameIcons() {
  const out = existsSync('public/games.json') ? JSON.parse(readFileSync('public/games.json', 'utf8')) : {};
  for (const g of GAMES.filter(g => g.liquipedia && !out[g.id])) {
    if (timeUp()) break;
    const r = await api(g.liquipedia, { action: 'query', prop: 'revisions', rvprop: 'content', rvslots: 'main', titles: 'Module:Info' });
    const text = r.query?.pages?.[0]?.revisions?.[0]?.slots?.main?.content || '';
    const file = text.match(/darkMode\s*=\s*['"]([^'"]+\.(?:png|svg|jpg))['"]/i)?.[1] || text.match(/logo\w*\s*=\s*['"]([^'"]+\.(?:png|svg))['"]/i)?.[1];
    if (!file) { log('no game logo for', g.id); continue; }
    const item = { image: file };
    await fetchLogos([item]);
    if (item.logo) for (const x of GAMES.filter(y => y.liquipedia === g.liquipedia)) out[x.id] = out[x.id] || item.logo;
  }
  writeFileSync('public/games.json', JSON.stringify(out));
  log('game logos', Object.keys(out).length);
}

// ---- 3e. Tournament covers: a real photo from the tournament's own page; when it has none,
// a photo from an Esports World Cup event of the same game (public/covers.json, by game)
const COVERS = 'public/covers';
const coverMap = prev.coverMap || {}; // 'wiki:Page' -> photo file ('' = page has none); 'game:<id>' -> photo file
const isPhoto = f => /\.(jpe?g)$/i.test(f) && !/(logo|icon|banner|sponsor|map_|_map|flag|bracket|swiss|format|key.?art|splash|poster|wallpaper|artwork|render|promo|schedule|graphic|chart|teamcardimage|\bart\b|summoner|harvesting|map)/i.test(f);
async function covers() {
  if (!existsSync(COVERS)) mkdirSync(COVERS, { recursive: true });
  // 1) photos used on each tournament page (prop=images takes up to 20 pages per request)
  for (const [k, v] of Object.entries(coverMap)) if (v && !isPhoto(v)) delete coverMap[k];
  const need = tournaments.filter(t => coverMap[t.key] === undefined);
  for (const [wiki, list] of Object.entries(Object.groupBy(need, t => t.wiki))) {
    for (const group of chunks(list, 20)) {
      if (timeUp()) break;
      const r = await api(wiki, { action: 'query', prop: 'images', imlimit: 'max', titles: group.map(t => t.page).join('|') });
      const pages = r.query?.pages || [];
      for (const t of group) {
        const pg = pages.find(p => p.title.replace(/ /g, '_') === t.page.replace(/ /g, '_'));
        if (!pg) continue;
        if (!pg.images && r.continue) continue; // cut off by paging: try again next run
        coverMap[t.key] = (pg.images || []).map(i => i.title.replace(/^File:/, '')).find(isPhoto) || '';
      }
    }
  }
  // 2) one photo per game from Esports World Cup events (Liquipedia hosts them with the organisers' permission)
  // search terms per game (the display name of some games isn't what photos are titled with)
  const SEARCH = { fighting: ['Street Fighter 6', 'Tekken 8', 'Evo'], eafc: ['EA Sports FC', 'FIFA', 'FC Pro'], cs2: ['Counter-Strike', 'CS2', 'Major'], ow2: ['Overwatch'], r6: ['Rainbow Six'], cod: ['Call of Duty'], codm: ['Call of Duty Mobile'], lol: ['League of Legends', 'LoL'], mlbb: ['Mobile Legends', 'MPL'], valorant: ['VALORANT', 'VCT', 'Champions'], simracing: ['Sim Racing', 'Formula'] };
  for (const g of GAMES.filter(g => g.liquipedia && !coverMap['game:' + g.id])) {
    if (timeUp()) break;
    const terms = [...(SEARCH[g.id] || []), g.name.replace(/[:(].*$/, '').trim(), g.short];
    const queries = [...terms.map(t => `"Esports World Cup" "${t}" filemime:image/jpeg`), ...terms.map(t => `"${t}" filemime:image/jpeg`)];
    let pick = '';
    for (const q of queries) {
      if (pick || timeUp()) break;
      let r = {}; try { r = await http('https://liquipedia.net/commons/api.php?' + new URLSearchParams({ format: 'json', formatversion: '2', action: 'query', list: 'search', srnamespace: '6', srlimit: '30', srsearch: q })); } catch (e) { log('game cover', g.id, e.message.slice(0, 80)); break; }
      const hits = (r.query?.search || []).map(x => x.title.replace(/^File:/, '')).filter(isPhoto);
      const lc = f => f.toLowerCase().replace(/_/g, ' ');
      pick = hits.find(f => terms.some(t => lc(f).includes(t.toLowerCase()))) || hits[0] || '';
      await new Promise(res => setTimeout(res, 2000));
    }
    coverMap['game:' + g.id] = pick;
    log('game cover', g.id, pick || '—');
  }
  // 3) download each photo once, wide enough for a sharp banner
  const files = [...new Set(Object.values(coverMap).filter(Boolean))].filter(f => !existsSync(`${COVERS}/${slugFile(f)}`));
  for (const group of chunks(files, 30)) {
    if (timeUp()) break;
    let r = {}; try { r = await http('https://liquipedia.net/commons/api.php?' + new URLSearchParams({ format: 'json', formatversion: '2', action: 'query', prop: 'imageinfo', iiprop: 'url', iiurlwidth: '1600', titles: group.map(f => 'File:' + f).join('|') })); } catch (e) { log('covers', e.message.slice(0, 80)); break; }
    const urls = Object.fromEntries((r.query?.pages || []).map(x => [x.title.replace(/^File:/, '').replace(/_/g, ' '), x.imageinfo?.[0]?.thumburl || x.imageinfo?.[0]?.url]));
    for (const f of group) {
      const u = urls[f.replace(/_/g, ' ')]; if (!u || timeUp()) continue;
      try { const { buf, type } = await http(u, { binary: true }); if (/^image\//.test(type) && buf.length < 4_000_000) writeFileSync(`${COVERS}/${slugFile(f)}`, buf); } catch (e) { log('cover', f, e.message); }
    }
  }
  const at = f => (f && existsSync(`${COVERS}/${slugFile(f)}`) ? `/covers/${slugFile(f)}` : '');
  for (const t of tournaments) t.cover = at(coverMap[t.key]);
  const byGame = {};
  for (const g of GAMES) { const c = at(coverMap['game:' + g.id]); if (c) byGame[g.id] = c; }
  writeFileSync('public/covers.json', JSON.stringify(byGame));
  log('covers', tournaments.filter(t => t.cover).length, 'tournaments ·', Object.keys(byGame).length, 'games');
}

// ---- 3c. Logos of every team that meets a Saudi club, kept once and reused across games and sources
async function opponentLogos() {
  const map = prev.logoMap || {};
  const ownKeys = new Set(teams.flatMap(t => [norm(t.name), norm(t.page)]));
  const want = new Map(); // wiki -> Set(name)
  for (const m of matches) for (const o of m.opp) {
    if (o.solo || !o.name) continue;
    const k = norm(o.name);
    if (!k || ownKeys.has(k) || map[k] !== undefined) continue;
    (want.get(m.wiki) || want.set(m.wiki, new Set()).get(m.wiki)).add(o.name);
  }
  const titleCase = n => n.replace(/\b\w/g, c => c.toUpperCase());
  for (const [wiki, names] of want) {
    for (const group of chunks([...names], 20)) {
      if (timeUp()) break;
      const variants = [...new Set(group.flatMap(n => [n, titleCase(n)]))];
      for (const part of chunks(variants, 40)) {
        const r = await api(wiki, { action: 'query', prop: 'revisions', rvprop: 'content', rvslots: 'main', titles: part.join('|'), redirects: '1' });
        const back = {};
        for (const x of r.query?.normalized || []) back[x.to] = x.from;
        for (const x of r.query?.redirects || []) back[x.to] = back[x.from] || x.from;
        for (const pg of r.query?.pages || []) {
          const box = parseTemplates(pg.revisions?.[0]?.slots?.main?.content || '', /^Infobox team$/i)[0];
          const asked = back[pg.title] || pg.title;
          const k = norm(asked);
          if (!box) { if (map[k] === undefined && !pg.missing) map[k] = null; continue; }
          const item = { image: cleanText(field(box, 'imagedark') || field(box, 'image')), display: cleanText(field(box, 'name')) || pg.title };
          await fetchLogos([item]);
          map[k] = { name: item.display, logo: item.logo || '' };
          map[norm(pg.title)] = map[k];
        }
      }
      for (const n of group) if (map[norm(n)] === undefined) map[norm(n)] = null; // not found: don't ask again
    }
  }
  prev.logoMap = map;
  log('team logo cache', Object.values(map).filter(Boolean).length);
}

// ---- 3b. Player pages: photo, country, real name, social accounts
// "Saudi Arabia" -> "sa" (every ISO region name Node knows, plus Liquipedia's spellings)
const COUNTRY = (() => {
  const dn = new Intl.DisplayNames(['en'], { type: 'region' }), m = {};
  for (let a = 65; a <= 90; a++) for (let b = 65; b <= 90; b++) { const c = String.fromCharCode(a, b); try { const n = dn.of(c); if (n && n !== c) m[n.toLowerCase()] = c.toLowerCase(); } catch {} }
  Object.assign(m, { 'united states': 'us', 'usa': 'us', 'united kingdom': 'gb', 'uk': 'gb', 'south korea': 'kr', 'korea': 'kr', 'russia': 'ru', 'czech republic': 'cz', 'turkey': 'tr', 'vietnam': 'vn', 'taiwan': 'tw', 'hong kong': 'hk', 'uae': 'ae', 'ivory coast': 'ci' });
  return m;
})();
const countryCode = name => COUNTRY[String(name).toLowerCase().trim()] || '';
function socialsOf(box) {
  return ['twitter', 'instagram', 'twitch', 'youtube', 'tiktok', 'kick'].map(k => {
    const v = cleanText(field(box, k)); if (!v) return null;
    return /^https?:/.test(v) ? v : { twitter: `https://x.com/${v}`, instagram: `https://instagram.com/${v}`, twitch: `https://twitch.tv/${v}`, youtube: `https://youtube.com/${v}`, tiktok: `https://tiktok.com/@${v}`, kick: `https://kick.com/${v}` }[k];
  }).filter(Boolean);
}
async function readPlayers(teams) {
  const byWiki = {};
  for (const t of teams) for (const p of t.players) (byWiki[t.wiki] ||= new Map()).set(p.link, p);
  const want = [];
  for (const [wiki, map] of Object.entries(byWiki)) {
    for (const group of chunks([...map.keys()], 15)) {
      if (timeUp()) break;
      const r = await api(wiki, { action: 'query', prop: 'revisions', rvprop: 'content', rvslots: 'main', titles: group.join('|'), redirects: '1' });
      const redir = Object.fromEntries((r.query?.redirects || []).map(x => [x.to, x.from]));
      for (const pg of r.query?.pages || []) {
        const p = map.get(pg.title) || map.get(redir[pg.title]);
        const box = parseTemplates(pg.revisions?.[0]?.slots?.main?.content || '', /^Infobox player$/i)[0];
        if (!p || !box) continue;
        p.name = p.name || cleanText(field(box, 'romanized_name') || field(box, 'name'));
        p.country = cleanText(field(box, 'country') || field(box, 'nationality'));
        p.image = cleanText(field(box, 'image'));
        p.social = socialsOf(box);
        if (!p.flag && p.country) p.flag = countryCode(p.country);
        if (!p.image && (p.flag === 'sa' || /saudi/i.test(p.country || ''))) p.image = await photoByName(p.link);
        if (p.image) want.push(p);
      }
    }
  }
  await downloadPhotos(want.map(p => p.image));
  for (const t of teams) for (const p of t.players) p.photo = photoPath(p.image);
  log('player photos', teams.reduce((a, t) => a + t.players.filter(p => p.photo).length, 0));
}

// Liquipedia names player photos "<Handle> at <Event>.jpg"; used when a player's infobox has no image
const cap = h => h.charAt(0).toUpperCase() + h.slice(1);
async function photoByName(handle) {
  if (!handle || handle.length < 3) return '';
  let r = {}; try { r = await http('https://liquipedia.net/commons/api.php?' + new URLSearchParams({ format: 'json', formatversion: '2', action: 'query', list: 'allimages', aiprefix: `${cap(handle)} at `, ailimit: '20' })); } catch { return ''; }
  const files = (r.query?.allimages || []).map(x => x.name.replace(/_/g, ' ')).filter(f => /\.(jpe?g|png|webp)$/i.test(f));
  const year = f => +(f.match(/(20\d\d)/g) || ['0']).pop();
  return files.sort((a, b) => year(b) - year(a))[0] || '';
}
async function downloadPhotos(images) {
  if (!existsSync('public/players')) mkdirSync('public/players', { recursive: true });
  for (const group of chunks([...new Set(images)].filter(i => i && !existsSync(`public/players/${photoFile(i)}`)), 40)) {
    if (timeUp()) break;
    let r = {}; try { r = await http(`https://liquipedia.net/commons/api.php?` + new URLSearchParams({ format: 'json', formatversion: '2', action: 'query', prop: 'imageinfo', iiprop: 'url', iiurlwidth: '1400', titles: group.map(i => 'File:' + i).join('|') })); } catch (e) { log('photos', e.message.slice(0, 80)); break; }
    const urls = Object.fromEntries((r.query?.pages || []).map(x => [x.title.replace(/^File:/, '').replace(/_/g, ' '), x.imageinfo?.[0]?.thumburl || x.imageinfo?.[0]?.url]));
    for (const i of group) {
      const u = urls[i.replace(/_/g, ' ')]; if (!u || timeUp()) continue;
      try { const { buf, type } = await http(u, { binary: true }); if (/^image\//.test(type) && buf.length < 6_000_000) writeFileSync(`public/players/${photoFile(i)}`, buf); } catch (e) { log('photo', i, e.message); }
    }
  }
}
const photoPath = img => !img ? '' : existsSync(`public/players/${photoFile(img)}`) ? `/players/${photoFile(img)}` : existsSync(`public/players/${slugFile(img)}`) ? `/players/${slugFile(img)}` : '';

// ---- 3g. Every active Saudi player on every game wiki (any team, Saudi or foreign), with start.gg ids for fighters
const people = prev.people || {}; // wiki -> { titles: [...], at: iso, read: { title: record | null } }
const PEOPLE_CATS = ['Saudi Arabian Players', 'Players from Saudi Arabia', 'Saudi Players'];
const OFF = /retired|inactive|banned|deceased|former/i;
async function saudiPlayers() {
  const wikis = [...new Set(GAMES.map(g => g.liquipedia).filter(Boolean))];
  for (const wiki of wikis) {
    if (timeUp()) break;
    const w = (people[wiki] ||= { titles: [], at: '', read: {} });
    if (w.at && !FULL) continue;
    const titles = [];
    for (const cat of PEOPLE_CATS) {
      let cont = {};
      while (cont && !timeUp()) {
        const r = await api(wiki, { action: 'query', list: 'categorymembers', cmtitle: 'Category:' + cat, cmlimit: '500', cmnamespace: '0', ...cont });
        titles.push(...(r.query?.categorymembers || []).map(x => x.title));
        cont = r.continue || null;
      }
      if (titles.length) { log('saudi players', wiki, titles.length, 'in', cat); break; }
    }
    w.titles = [...new Set(titles)]; w.at = new Date().toISOString();
  }
  for (const wiki of wikis) {
    const w = people[wiki]; if (!w) continue;
    const todo = w.titles.filter(t => FULL || w.read[t] === undefined);
    for (const group of chunks(todo, 15)) {
      if (timeUp()) break;
      const r = await api(wiki, { action: 'query', prop: 'revisions', rvprop: 'content', rvslots: 'main', titles: group.join('|') });
      for (const pg of r.query?.pages || []) {
        const box = parseTemplates(pg.revisions?.[0]?.slots?.main?.content || '', /^Infobox player$/i)[0];
        if (!box) { w.read[pg.title] = null; continue; }
        const status = cleanText(field(box, 'status'));
        const country = cleanText(field(box, 'country') || field(box, 'nationality'));
        if (OFF.test(status) || (country && !/saudi/i.test(country))) { w.read[pg.title] = null; continue; }
        let image = cleanText(field(box, 'image'));
        if (!image) image = await photoByName(cleanText(field(box, 'id')) || pg.title);
        w.read[pg.title] = {
          wiki, link: pg.title, handle: cleanText(field(box, 'id')) || pg.title.replace(/ \(.*\)$/, ''), name: cleanText(field(box, 'romanized_name') || field(box, 'name')),
          team: cleanText(field(box, 'team')), image, social: socialsOf(box), startgg: cleanText(field(box, 'startgg')).replace(/^.*user\//, ''),
        };
      }
    }
  }
  const all = Object.values(people).flatMap(w => Object.values(w.read).filter(Boolean));
  await downloadPhotos(all.map(x => x.image).filter(Boolean));
  const gameOf = Object.fromEntries(GAMES.filter(g => g.liquipedia).map(g => [g.liquipedia, g.id]));
  const out = all.map(x => ({ ...x, image: undefined, game: gameOf[x.wiki] || '', photo: photoPath(x.image) }));
  log('saudi players total', out.length, '· with photo', out.filter(x => x.photo).length, '· start.gg', out.filter(x => x.startgg).length);
  return out;
}

// ---- 3f. Saudi players the platform knows that are not on a crawled roster (scripts/liquipedia/extra-players.json)
const photoMap = prev.photoMap || {}; // 'wiki:Handle' -> image file ('' = none found)
async function extraPhotos() {
  let extra = []; try { extra = JSON.parse(readFileSync('scripts/liquipedia/extra-players.json', 'utf8')); } catch {}
  const wikiOf = Object.fromEntries(GAMES.map(g => [g.id, g.liquipedia]));
  const todo = extra.map(x => ({ ...x, wiki: wikiOf[x.game] })).filter(x => x.wiki && (photoMap[`${x.wiki}:${x.handle}`] === undefined || (FULL && !photoMap[`${x.wiki}:${x.handle}`])));
  for (const [wiki, list] of Object.entries(Object.groupBy(todo, x => x.wiki))) {
    for (const group of chunks(list, 15)) {
      if (timeUp()) break;
      const r = await api(wiki, { action: 'query', prop: 'revisions', rvprop: 'content', rvslots: 'main', titles: group.map(x => x.handle).join('|'), redirects: '1' });
      const redir = Object.fromEntries((r.query?.redirects || []).map(x => [x.to, x.from]));
      const norm1 = t => t.replace(/_/g, ' ').toLowerCase();
      for (const x of group) {
        const pg = (r.query?.pages || []).find(p => norm1(p.title) === norm1(x.handle) || norm1(redir[p.title] || '') === norm1(x.handle));
        const box = pg && parseTemplates(pg.revisions?.[0]?.slots?.main?.content || '', /^Infobox player$/i)[0];
        let img = box ? cleanText(field(box, 'image')) : '';
        if (!img && pg && !pg.missing) img = await photoByName(x.handle); // only for real player pages, so a common name can't grab a stranger
        photoMap[`${wiki}:${x.handle}`] = img || '';
      }
    }
  }
  await downloadPhotos(Object.values(photoMap).filter(Boolean));
  const items = extra.map(x => ({ ...x, photo: photoPath(photoMap[`${wikiOf[x.game]}:${x.handle}`]) })).filter(x => x.photo);
  log('extra player photos', items.length, 'of', extra.length);
  return items;
}

// ---- 4. Tournaments that link to a Saudi team page (recent + upcoming)
async function findTournamentPages(teams) {
  const year = new Date().getUTCFullYear();
  const re = new RegExp(`(${year}|${year + 1})`);
  const pages = new Map(); // wiki:title -> {wiki,title}
  for (const t of teams) {
    if (timeUp()) break;
    const r = await api(t.wiki, { action: 'query', list: 'backlinks', bltitle: t.page, blnamespace: '0', bllimit: '500' });
    for (const b of r.query?.backlinks || []) if (re.test(b.title)) pages.set(`${t.wiki}:${b.title}`, { wiki: t.wiki, title: b.title });
  }
  return [...pages.values()];
}

// ---- 5. Read tournament (sub)pages: infobox + matches + prize-pool placements
const TZ = { UTC: 0, GMT: 0, CET: 1, CEST: 2, EET: 2, EEST: 3, AST: 3, MSK: 3, GST: 4, PKT: 5, IST: 5.5, ICT: 7, WIB: 7, SGT: 8, PHT: 8, CST: -6, CDT: -5, KST: 9, JST: 9, AEST: 10, AEDT: 11, BST: 1, WET: 0, WEST: 1, EST: -5, EDT: -4, PST: -8, PDT: -7, MST: -7, MDT: -6, BRT: -3, ART: -3, TRT: 3 };

function readMatches(text, saudi) {
  const out = [];
  for (const m of parseTemplates(text, /^Match$/i)) {
    // battle royale lobbies (opponent3…opponent12+) are not head-to-head matches: never pair two of their teams
    if (field(m, 'opponent3')) continue;
    const opp = [1, 2].map(i => {
      const o = field(m, `opponent${i}`) || '';
      const inner = parseTemplates(o, /Opponent$/i)[0];
      const name = cleanText(inner ? (field(inner, '1') || field(inner, 'template') || field(inner, 'name') || field(inner, 'p1')) : o);
      const score = cleanText(inner ? field(inner, 'score') : '');
      const solo = !!inner && /^(Solo|Player|1)Opponent$/i.test(inner.name);
      const flag = solo ? cleanText(field(inner, 'flag') || field(inner, 'p1flag')).toLowerCase() : '';
      return { name, score: score === '' || isNaN(+score) ? null : +score, ...(solo ? { solo: true, flag } : {}) };
    });
    if (!opp[0].name || !opp[1].name || /^(tbd|bye)$/i.test(opp[0].name + opp[1].name)) continue;
    if (!saudi(opp[0].name, opp[0]) && !saudi(opp[1].name, opp[1])) continue;
    const date = parseLpDate(field(m, 'date'), TZ);
    if (!date) continue;
    const maps = [];
    for (let i = 1; i <= 9; i++) {
      const mp = field(m, `map${i}`); if (!mp) continue;
      const t = parseTemplates(mp, /^Map$/i)[0]; if (!t) continue;
      const s1 = cleanText(field(t, 'score1')), s2 = cleanText(field(t, 'score2'));
      const name = cleanText(field(t, 'map'));
      const fin = cleanText(field(t, 'finished')).toLowerCase();
      if (fin === 'skip') continue;
      // some games (Free Fire, Valorant-style map scores) only give the map score: the higher score took the map
      let winner = cleanText(field(t, 'winner'));
      if (!winner && /^(true|1|yes)$/.test(fin) && s1 !== '' && s2 !== '' && +s1 !== +s2) winner = +s1 > +s2 ? '1' : '2';
      if (name || s1 || s2) maps.push({ map: name, s1: s1 === '' ? null : +s1, s2: s2 === '' ? null : +s2, winner, done: /^(true|1|yes)$/.test(fin) });
    }
    // Liquipedia match2 sums map wins when score isn't given
    for (const k of [0, 1]) if (opp[k].score == null && maps.length) opp[k].score = maps.filter(x => x.winner === String(k + 1)).length || (maps.some(x => x.winner) ? 0 : null);
    const bo = +cleanText(field(m, 'bestof')) || 0;
    const wins = [0, 1].map(k => maps.filter(x => x.winner === String(k + 1)).length);
    const finished = /^(true|1|yes)$/i.test(cleanText(field(m, 'finished'))) || !!cleanText(field(m, 'winner'))
      || (maps.length > 0 && maps.every(x => x.done) && (!bo || Math.max(...wins) > bo / 2 || maps.length >= bo));
    const twitch = cleanText(field(m, 'twitch') || field(m, 'stream'));
    out.push({ date, finished, bestof: +cleanText(field(m, 'bestof')) || null, opp, maps: maps.slice(0, 9).map(({ done, ...x }) => x), stream: twitch && !/^https?:/.test(twitch) ? `https://twitch.tv/${twitch}` : twitch });
  }
  return out;
}

// battle royale lobbies (Free Fire, PUBG Mobile, Apex, Fortnite…):
// {{Match|p_kill=1|p1=12|p2=9…|map1={{Map|date=…|map=Bermuda|finished=true}}|opponent1={{TeamOpponent|team falcons|startingpoints=29|m1={{MS|4|8}}…}}…}}
// MS = placement | kills. Points = starting points + placement points + kills × p_kill.
function readLobbies(text, saudi) {
  const out = [];
  const headers = new Map(); // raw match text -> "Day 1: A vs B"
  for (const ml of parseTemplates(text, /^Matchlist$/i))
    for (let i = 1; i <= 60; i++) { const mt = field(ml, `M${i}`); if (mt) headers.set(mt.trim(), cleanText(field(ml, `M${i}header`)) || `#${i}`); }
  let n = 0;
  for (const m of parseTemplates(text, /^Match$/i)) {
    if (!field(m, 'opponent3')) continue;
    n++;
    const pkill = +cleanText(field(m, 'p_kill')) || 0;
    const pts = place => +cleanText(field(m, `p${place}`)) || 0;
    const maps = [];
    for (let i = 1; i <= 24; i++) {
      const mp = field(m, `map${i}`); if (!mp) continue;
      const t = parseTemplates(mp, /^Map$/i)[0]; if (!t) continue;
      maps.push({ i, map: cleanText(field(t, 'map')), date: parseLpDate(field(t, 'date'), TZ), done: /^(true|1)$/i.test(cleanText(field(t, 'finished'))) });
    }
    const teams = [];
    for (let k = 1; k <= 30; k++) {
      const o = field(m, `opponent${k}`); if (!o) continue;
      const inner = parseTemplates(o, /Opponent$/i)[0]; if (!inner) continue;
      const name = cleanText(field(inner, '1') || field(inner, 'template')); if (!name || /^tbd$/i.test(name)) continue;
      const start = +cleanText(field(inner, 'startingpoints')) || 0;
      const games = [];
      let points = start, kills = 0;
      for (const mp of maps) {
        const ms = parseTemplates(field(inner, `m${mp.i}`) || '', /^MS$/i)[0];
        const place = ms ? cleanText(field(ms, '1')) : '', k = ms ? cleanText(field(ms, '2')) : '';
        if (!place || place === '-' || isNaN(+place)) { games.push(null); continue; }
        points += pts(+place) + (+k || 0) * pkill; kills += +k || 0;
        games.push({ p: +place, k: +k || 0 });
      }
      teams.push({ name, start, points, kills, games, played: games.filter(Boolean).length });
    }
    if (teams.length < 3 || !teams.some(t => saudi(t.name))) continue;
    teams.sort((a, b) => b.points - a.points || b.kills - a.kills);
    teams.forEach((t, i) => { t.rank = i + 1; });
    const dates = maps.map(x => x.date).filter(Boolean).sort();
    const date = dates[0] || parseLpDate(field(m, 'date'), TZ);
    if (!date) continue;
    out.push({
      title: headers.get(m.raw.trim()) || headers.get(`{{${m.raw.trim().replace(/^\{\{/, '')}`) || `#${n}`, date, end: dates.at(-1) || date,
      finished: /^(true|1)$/i.test(cleanText(field(m, 'finished'))) || (maps.length > 0 && maps.every(x => x.done)),
      games: maps.length, played: maps.filter(x => x.done).length, teamCount: teams.length, maps: maps.map(x => x.map),
      saudi: teams.filter(t => saudi(t.name)).map(t => ({ name: t.name, rank: t.rank, points: t.points, kills: t.kills, games: t.games })),
      top: teams.slice(0, 3).map(t => ({ name: t.name, points: t.points })),
    });
  }
  return out;
}

function readPlacements(text, saudi) {
  const out = [];
  // modern prize pool: {{Slot|place=1|usdprize=...|{{Opponent|Team Falcons}}}} ; older: {{prize pool slot|place=1|usdprize=...|team=...}}
  for (const s of parseTemplates(text, /^(Slot|prize pool slot)$/i)) {
    const place = cleanText(field(s, 'place')); if (!place) continue;
    const prize = cleanText(field(s, 'usdprize'));
    const names = [...s.raw.matchAll(/\{\{\s*(?:Team)?Opponent\s*\|\s*([^|}]+)/gi)].map(x => x[1].trim())
      .concat(['team', 'team1', 'team2', '1'].map(k => cleanText(field(s, k))).filter(Boolean));
    for (const n of names) if (saudi(n)) out.push({ name: n, place, prize: prize ? `$${Number(prize.replace(/,/g, '')).toLocaleString('en-US')}` : '' });
  }
  return out;
}

async function readTournaments(pages, saudi) {
  const byWiki = Object.groupBy(pages, p => p.wiki);
  const tours = new Map(), matches = [], lobbies = [], readPages = [];
  for (const [wiki, list] of Object.entries(byWiki)) {
    for (const group of chunks(list.sort((a, b) => a.title.localeCompare(b.title)), 8)) { // tournament pages are large: small batches
      if (timeUp()) break;
      const r = await api(wiki, { action: 'query', prop: 'revisions', rvprop: 'content', rvslots: 'main', titles: group.map(p => p.title).join('|') });
      for (const p of r.query?.pages || []) {
        readPages.push(`${wiki}:${p.title}`);
        const text = p.revisions?.[0]?.slots?.main?.content || '';
        const box = parseTemplates(text, /^Infobox (league|tournament)$/i)[0];
        if (box) {
          const prize = cleanText(field(box, 'prizepoolusd')) || cleanText(field(box, 'prizepool'));
          tours.set(`${wiki}:${p.title}`, {
            key: `${wiki}:${p.title}`, wiki, page: p.title, name: cleanText(field(box, 'name')) || p.title.replace(/_/g, ' '),
            sdate: isoDay(field(box, 'sdate') || field(box, 'date')), edate: isoDay(field(box, 'edate') || field(box, 'date')),
            prize: prize && /^[\d,.]+$/.test(prize) ? `$${Number(prize.replace(/,/g, '')).toLocaleString('en-US')}` : prize,
            tier: cleanText(field(box, 'liquipediatier')), type: cleanText(field(box, 'type')),
            location: [field(box, 'city'), field(box, 'location'), field(box, 'country')].map(cleanText).filter(Boolean)[0] || '',
            image: cleanText(field(box, 'icondark') || field(box, 'icon') || field(box, 'image')),
            organizer: cleanText(field(box, 'organizer')), saudi: [], pages: [p.title],
          });
        }
        p._text = text;
      }
      for (const p of r.query?.pages || []) {
        const parent = [...tours.values(), ...tournaments].filter(t => t.wiki === wiki && (p.title === t.page || p.title.startsWith(t.page + '/')))
          .sort((a, b) => b.page.length - a.page.length)[0];
        const key = parent?.key || `${wiki}:${p.title.split('/').slice(0, -1).join('/') || p.title}`;
        if (parent && !parent.pages.includes(p.title)) parent.pages.push(p.title);
        for (const pl of readPlacements(p._text, saudi)) (parent?.saudi || []).push(pl);
        if (parent) { // participants (teams invited/qualified) even before any placement or match exists
          const cands = [...p._text.matchAll(/\{\{\s*(?:Team)?(?:Opponent|Card)\s*\|\s*(?:team=)?([^|}\n]+)/gi), ...p._text.matchAll(/\|\s*team\d*\s*=\s*([^|}\n]+)/gi)].map(x => x[1].trim());
          for (const n of new Set(cands)) if (saudi(n) && !parent.saudi.some(x => norm(x.name) === norm(n))) parent.saudi.push({ name: n, place: '', prize: '' });
          // the lineup each Saudi club actually fielded: {{TeamCard|team=Geekay Esports|p1=...|p1flag=fr|...}}
          // newer format: {{TeamParticipants|{{Opponent|Team Falcons|players={{Persons|{{Person|ONFIRE|flag=th}}...}}}}}}
          for (const tp of parseTemplates(p._text, /^TeamParticipants$/i)) {
            for (const o of parseTemplates(tp.raw.replace(/^\{\{\s*TeamParticipants/i, ''), /^Opponent$/i)) {
              const tn = cleanText(field(o, '1')); if (!tn || !saudi(tn)) continue;
              const roster = parseTemplates(field(o, 'players') || '', /^Person$/i)
                .filter(x => !/coach|manager|analyst/i.test(cleanText(field(x, 'role') || '')))
                .map(x => ({ h: cleanText(field(x, '1')), f: cleanText(field(x, 'flag')).toLowerCase().slice(0, 2), l: cleanText(field(x, 'link')) || cleanText(field(x, '1')) }))
                .filter(x => x.h);
              if (!roster.length) continue;
              let e = parent.saudi.find(x => norm(x.name) === norm(tn));
              if (!e) parent.saudi.push(e = { name: tn, place: '', prize: '' });
              e.roster = roster;
            }
          }
          for (const card of parseTemplates(p._text, /^TeamCard$/i)) {
            const tn = cleanText(field(card, 'team')); if (!tn || !saudi(tn)) continue;
            const roster = [];
            for (let i = 1; i <= 8; i++) {
              const h = cleanText(field(card, `p${i}`)); if (!h) continue;
              roster.push({ h, f: cleanText(field(card, `p${i}flag`)).toLowerCase().slice(0, 2), l: cleanText(field(card, `p${i}link`)) || h });
            }
            if (!roster.length) continue;
            let e = parent.saudi.find(x => norm(x.name) === norm(tn));
            if (!e) parent.saudi.push(e = { name: tn, place: '', prize: '' });
            e.roster = roster;
          }
        }
        for (const lb of readLobbies(p._text, saudi)) {
          const id = createHash('sha1').update(`${wiki}|${p.title}|${lb.title}|${lb.date}`).digest('hex').slice(0, 16);
          lobbies.push({ id: `${wiki}:${id}`, wiki, tournament: key, page: p.title, ...lb });
        }
        for (const m of readMatches(p._text, saudi)) {
          const id = createHash('sha1').update(`${wiki}|${p.title}|${m.date}|${m.opp[0].name}|${m.opp[1].name}`).digest('hex').slice(0, 16);
          matches.push({ id: `${wiki}:${id}`, wiki, tournament: key, page: p.title, ...m });
        }
      }
    }
  }
  return { tournaments: [...tours.values()], matches, lobbies, readPages };
}

// ---------------------------------------------------------------- main
const isSaudiName = teams => {
  const set = new Set([...known.flatMap(c => [c.name, ...c.aliases]), ...teams.filter(t => t.saudi).flatMap(t => [t.name, t.page])].map(norm).filter(Boolean));
  const players = new Set(teams.flatMap(t => t.players.map(p => norm(p.id))));
  // a solo opponent counts when he plays for a Saudi club or carries the Saudi flag
  return (n, o) => (o?.solo ? o.flag === 'sa' || players.has(norm(n)) : set.has(norm(n)));
};

let teams = prev.teams || [], tournaments = prev.tournaments || [], matches = prev.matches || [], lobbies = prev.lobbies || [];
let queue = prev.queue || [], read = new Set(prev.read || []);
const known1 = t => known.some(k => norm(k.name) === norm(t.name) || norm(k.name) === norm(t.page) || k.aliases.some(a => norm(a) === norm(t.name)));
const merge = fresh => {
  // a re-read keeps what earlier reads found (placements from the rendered prize pool, event lineups)
  const old = new Map(tournaments.map(t => [t.key, t]));
  for (const t of fresh.tournaments) {
    const o = old.get(t.key); if (!o) continue;
    for (const x of o.saudi || []) {
      const y = t.saudi.find(z => norm(z.name) === norm(x.name));
      if (!y) { t.saudi.push(x); continue; }
      if (!y.place && x.place) { y.place = x.place; y.prize = y.prize || x.prize; }
      if (!y.roster && x.roster) y.roster = x.roster;
    }
  }
  const keys = new Set(fresh.tournaments.map(t => t.key));
  tournaments = [...tournaments.filter(t => !keys.has(t.key)), ...fresh.tournaments];
  const pages = new Set(fresh.readPages);
  matches = [...matches.filter(m => !pages.has(`${m.wiki}:${m.page}`)), ...fresh.matches];
  lobbies = [...lobbies.filter(m => !pages.has(`${m.wiki}:${m.page}`)), ...(fresh.lobbies || [])];
  for (const p of fresh.readPages) read.add(p);
};

if (FULL || !teams.length) {
  const found = await discover();
  log('discovered', found.length, 'team pages');
  const all = await readTeams(found);
  // keep active Saudi teams that field players, plus every club we already track
  const fresh = all.filter(t => !isCountry(t.name) && !isCountry(t.page) && (known1(t) || (t.saudi && !t.disbanded && t.players.length)));
  // an interrupted discovery must never shrink the list: keep previous teams that weren't re-read
  if (blocked || timeUp()) { const key = t => `${t.wiki}:${t.page}`; const got = new Set(fresh.map(key)); teams = [...teams.filter(t => !got.has(key(t))), ...fresh]; }
  else teams = fresh;
  log('teams kept', teams.length, 'of', all.length, '· players', teams.reduce((a, t) => a + t.players.length, 0));
  await fetchLogos(teams);
  await readAutoRosters(teams, 0); // apply saved auto rosters; new ones are read after the tournaments
  await readPlayers(teams);
  const pages = await findTournamentPages(teams.filter(t => !t.disbanded));
  // re-read active tournaments every day; queue pages never read
  const activeKeys = new Set(tournaments.filter(t => !t.edate || t.edate >= isoDay(new Date(Date.now() - 3 * 864e5))).flatMap(t => t.pages.map(p => `${t.wiki}:${p}`)));
  queue = [...new Set([...queue, ...pages.map(p => `${p.wiki}:${p.title}`).filter(k => !read.has(k) || activeKeys.has(k))])];
  log('tournament pages linked', pages.length, '· queued', queue.length);
}
// once: re-read recent battle royale events so their lobby results are filled in
if (!prev.lobbiesV1) {
  const since = isoDay(new Date(Date.now() - 90 * 864e5));
  const br = tournaments.filter(t => /^(freefire|pubgmobile|pubg|apexlegends|fortnite|warzone|callofduty)$/.test(t.wiki) && (t.edate || t.sdate || '') >= since);
  queue = [...new Set([...br.flatMap(t => t.pages.map(p => `${t.wiki}:${p}`)), ...queue])];
  log('battle royale backfill', br.length, 'events');
}
// every run: refresh running / upcoming tournaments first, then work through the queue
{
  const lo = isoDay(new Date(Date.now() - 2 * 864e5)), hi = isoDay(new Date(Date.now() + 14 * 864e5));
  const lo14 = isoDay(new Date(Date.now() - 14 * 864e5));
  // running/upcoming, plus anything finished in the last two weeks whose Saudi placements aren't in yet
  const active = tournaments.filter(t => ((!t.edate || t.edate >= lo) && (!t.sdate || t.sdate <= hi))
    || (t.edate && t.edate >= lo14 && t.edate < lo && t.saudi.some(x => !x.place)));
  const activePages = active.flatMap(t => t.pages.map(title => `${t.wiki}:${title}`));
  const todo = [...new Set([...activePages, ...queue])];
  const saudi = isSaudiName(teams);
  log('active tournaments', active.length, '· pages to read', todo.length);
  const fresh = await readTournaments(todo.map(k => { const i = k.indexOf(':'); return { wiki: k.slice(0, i), title: k.slice(i + 1) }; }), saudi);
  merge(fresh);
  const done = new Set(fresh.readPages);
  queue = queue.filter(k => !done.has(k));
  log('read', fresh.readPages.length, 'pages · queue left', queue.length);
}
await renderedPlacements(FULL ? 12 : 6);
// then, with what's left of the run: a few more auto-generated rosters (30 s each) and their players' details
if (teams.length && !timeUp()) {
  const empty = teams.filter(t => !t.players.length);
  await readAutoRosters(teams, FULL ? 20 : 5);
  const filled = empty.filter(t => t.players.length);
  if (filled.length) await readPlayers(filled);
}

await fetchLogos(tournaments);
await gameIcons();
await opponentLogos();
await covers();
const extraItems = await extraPhotos();
const peopleItems = await saudiPlayers();

// keep the snapshot focused: tournaments with a Saudi club, from last year on
const keep = new Set([...matches.filter(m => !m.opp.some(o => isCountry(o.name))).map(m => m.tournament), ...lobbies.map(l => l.tournament)]);
const nationsKey = new Set(tournaments.filter(t => {
  if (NATIONS_EVENT.test(t.name) || NATIONS_EVENT.test(t.page)) return true;
  if (NOT_EVENT.test(t.name) || NOT_EVENT.test(t.page)) return true;
  const ms = matches.filter(m => m.tournament === t.key);
  return ms.length && ms.filter(m => m.opp.some(o => isCountry(o.name))).length / ms.length > 0.5;
}).map(t => t.key));
tournaments = tournaments.filter(t => !nationsKey.has(t.key) && (t.saudi.length || keep.has(t.key)));
matches = matches.filter(m => !nationsKey.has(m.tournament) && !m.opp.some(o => isCountry(o.name)));
for (const t of tournaments) t.saudi = (t.saudi || []).filter(x => !isCountry(x.name));
// ---- write: crawler state + only the records that changed, in small parts the Worker can digest per cron run
const hashes = prev.hashes || {};
const nextHashes = {};
const changed = { logos: [], photos: [], people: [], teams: [], tournaments: [], matches: [], lobbies: [] }; // every record, tagged with a hash
let anyChange = false;
const slim = { teams: t => ({ ...t, image: undefined }), tournaments: t => ({ ...t, image: undefined, pages: undefined }), matches: m => m, lobbies: l => l };
for (const it of peopleItems) { const k = `people:${it.wiki}:${it.link}`; const h = createHash('sha1').update(JSON.stringify(it)).digest('hex').slice(0, 12); nextHashes[k] = h; if (hashes[k] !== h) anyChange = true; changed.people.push({ ...it, _k: k, _h: h }); }
for (const it of extraItems) { const k = `photos:${it.game}:${it.handle}`; const h = createHash('sha1').update(JSON.stringify(it)).digest('hex').slice(0, 12); nextHashes[k] = h; if (hashes[k] !== h) anyChange = true; changed.photos.push({ ...it, _k: k, _h: h }); }
{ const tk = new Set(tournaments.map(t => t.key)); lobbies = lobbies.filter(l => tk.has(l.tournament)); }
for (const kind of ['teams', 'tournaments', 'matches', 'lobbies']) {
  const list = { teams, tournaments, matches, lobbies }[kind];
  for (const item of list) {
    const key = kind === 'teams' ? `${item.wiki}:${item.page}` : kind === 'tournaments' ? item.key : item.id; // matches & lobbies: id
    const rec = slim[kind](item);
    const h = createHash('sha1').update(JSON.stringify(rec)).digest('hex').slice(0, 12);
    nextHashes[`${kind}:${key}`] = h;
    if (hashes[`${kind}:${key}`] !== h) anyChange = true;
    changed[kind].push({ ...rec, _k: `${kind}:${key}`, _h: h });
  }
}
const generated = new Date().toISOString();
const logoMap = prev.logoMap || {};
for (const t of teams) if (t.logo) for (const k of [norm(t.name), norm(t.page)]) logoMap[k] = { name: t.name, logo: t.logo };
const logoItems = Object.entries(logoMap).filter(([, v]) => v && v.logo).map(([k, v]) => ({ k, name: v.name, logo: v.logo }));
for (const it of logoItems) { const h = createHash('sha1').update(JSON.stringify(it)).digest('hex').slice(0, 12); nextHashes[`logos:${it.k}`] = h; if (hashes[`logos:${it.k}`] !== h) anyChange = true; changed.logos.push({ ...it, _k: `logos:${it.k}`, _h: h }); }
writeFileSync(STATE, JSON.stringify({ generated, teams, tournaments, matches, lobbies, queue, read: [...read], hashes: nextHashes, logoMap, coverMap, photoMap, people, autoRoster, ppDone, lobbiesV1: true }));
const total = changed.logos.length + changed.teams.length + changed.tournaments.length + changed.matches.length;
const prevMan = existsSync(`${PARTS}/manifest.json`) ? JSON.parse(readFileSync(`${PARTS}/manifest.json`, 'utf8')) : null;
if (!anyChange && prevMan?.v === 2) { log('no changes to publish'); process.exit(0); }
// teams first (clubs), then tournaments, then matches; ~60 records per file
const { rmSync } = await import('node:fs');
rmSync(PARTS, { recursive: true, force: true }); mkdirSync(PARTS, { recursive: true });
if (existsSync(OUT)) rmSync(OUT);
const parts = [];
for (const kind of ['logos', 'teams', 'people', 'photos', 'tournaments', 'matches', 'lobbies']) {
  // all team names stay available to the Worker for logos and new-club checks
  for (const [i, items] of chunks(changed[kind], kind === 'logos' ? 150 : 60).entries()) {
    const name = `${kind}-${i}.json`;
    writeFileSync(`${PARTS}/${name}`, JSON.stringify({ kind, items }));
    parts.push(name);
  }
}
const active = [...new Set([...tournaments.flatMap(t => (t.saudi || []).map(x => x.name)), ...matches.flatMap(m => m.opp.map(o => o.name))])];
const logos = Object.fromEntries(Object.entries(logoMap).filter(([, v]) => v && v.logo).map(([k, v]) => [k, v.logo]));
const names = Object.fromEntries(Object.entries(logoMap).filter(([, v]) => v && v.name).map(([k, v]) => [k, v.name]));
writeFileSync(`${PARTS}/manifest.json`, JSON.stringify({ v: 2, generated, parts, active, logos, names }));
log(`published ${total} records in ${parts.length} parts · totals: ${teams.length} teams, ${tournaments.length} tournaments, ${matches.length} matches · ${calls} API calls · ${((Date.now() - started) / 60e3).toFixed(1)} min`);
