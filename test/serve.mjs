// Local preview server: Worker + static assets + SQLite D1 shim (port 8788)
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
const db = new DatabaseSync(':memory:');
db.exec(readFileSync('migrations/0001_init.sql', 'utf8')); db.exec(readFileSync('migrations/0002_seed.sql', 'utf8'));
class Stmt { constructor(s, a = []) { this.s = s; this.a = a; } bind(...a) { return new Stmt(this.s, a); }
  async first() { return db.prepare(this.s).get(...this.a) ?? null; } async all() { return { results: db.prepare(this.s).all(...this.a) }; }
  async run() { return { meta: { changes: Number(db.prepare(this.s).run(...this.a).changes) } }; } }
const DB = { prepare: s => new Stmt(s), batch: l => Promise.all(l.map(s => s.run())) };
// demo live data so the UI can be checked
const now = Date.now(), iso = t => new Date(t).toISOString().replace(/\.\d+Z/, 'Z');
db.exec(`INSERT INTO tournaments(id,name,game,start_date,end_date,status,venue,prize,logo,source,updated) VALUES('t_demo','Saudi eLeague 2026 — Championship','valorant','2026-12-14','2026-12-18','live','Riyadh · SEF Arena','SAR 1,000,000','','manual','x')`);
const ins = db.prepare(`INSERT INTO matches(id,tournament_id,game,at,status,a_name,a_club,b_name,b_club,sa,sb,best_of,stage,source,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?, 'manual','x')`);
ins.run('m_d1','t_demo','valorant',iso(now-3600e3),'live','Twisted Minds','c_tw','Team Falcons','c_fal',2,1,5,'Grand Final'); db.prepare("UPDATE matches SET maps=? WHERE id='m_d1'").run(JSON.stringify([{map:'Ascent',a:13,b:9,winner:'a'},{map:'Lotus',a:10,b:13,winner:'b'},{map:'Haven',a:13,b:11,winner:'a'},{map:'Sunset',a:9,b:7,winner:''}]));
ins.run('m_d2','t_demo','valorant',iso(now-1800e3),'live','Al Qadsiah','c_qad','Geekay Esports','c_gk',0,1,3,'Semi-final');
ins.run('m_d3','t_demo','valorant',iso(now+2*3600e3),'upcoming','Team Vision','c_vis','AlUla Club','c_ula',null,null,3,'Lower bracket');
ins.run('m_d4','t_demo','valorant',iso(now+26*3600e3),'upcoming','R8 Esports','c_org89','Rafha Esports','c_org90',null,null,3,'Lower bracket');
db.exec("INSERT OR IGNORE INTO tournament_clubs(tournament_id,club_id) VALUES('t_demo','c_tw'),('t_demo','c_fal'),('t_demo','c_qad'),('t_demo','c_gk'),('t_demo','c_vis'),('t_demo','c_ula'),('t_demo','c_org89'),('t_demo','c_org90')");
db.prepare("INSERT INTO achievements(id,club_id,title,game,placement,prize,date,source,updated) VALUES('a_demo','c_fal','Esports World Cup 2026 — Club Championship','other','1','$7,000,000',?,'manual','x')").run(new Date().toISOString().slice(0,10));
// demo battle royale lobby (numbers from a real Free Fire lobby)
db.exec("CREATE TABLE IF NOT EXISTS lobbies (id TEXT PRIMARY KEY, tournament_id TEXT, game TEXT NOT NULL DEFAULT '', title TEXT NOT NULL DEFAULT '', at TEXT NOT NULL, end_at TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'upcoming', games INTEGER NOT NULL DEFAULT 0, played INTEGER NOT NULL DEFAULT 0, teams INTEGER NOT NULL DEFAULT 0, clubs TEXT NOT NULL DEFAULT '', data TEXT NOT NULL DEFAULT '{}', updated TEXT NOT NULL DEFAULT '')");
db.prepare("INSERT INTO lobbies(id,tournament_id,game,title,at,end_at,status,games,played,teams,clubs,data,updated) VALUES('l_demo','t_demo','freefire','Day 1: A vs B',?,?,'done',6,6,12,'c_fal',?,'x')").run(iso(now-20*3600e3), iso(now-18*3600e3),
  JSON.stringify({ saudi: [{ name: 'Team Falcons', club: 'c_fal', logo: '/logos/falcons-mark.png', rank: 6, points: 77, kills: 32, games: [null, null, { p: 4, k: 8 }, { p: 6, k: 4 }, { p: 7, k: 18 }, { p: 12, k: 2 }] }],
    top: [{ name: 'Tsg Army', points: 139, logo: '' }, { name: 'secret wag', points: 119, logo: '' }, { name: 'Acrux', points: 94, logo: '' }], url: 'https://liquipedia.net/freefire/' }));
db.prepare("INSERT INTO lobbies(id,tournament_id,game,title,at,end_at,status,games,played,teams,clubs,data,updated) VALUES('l_demo2','t_demo','freefire','Day 3: A vs C',?,?,'live',6,3,12,'c_fal',?,'x')").run(iso(now-3600e3), iso(now+3600e3),
  JSON.stringify({ saudi: [{ name: 'Team Falcons', club: 'c_fal', logo: '/logos/falcons-mark.png', rank: 1, points: 61, kills: 30, games: [{ p: 1, k: 14 }, { p: 3, k: 9 }, { p: 2, k: 7 }, null, null, null] }],
    top: [{ name: 'Team Falcons', points: 61, logo: '/logos/falcons-mark.png' }, { name: 'shadow esports', points: 48, logo: '' }, { name: 'Acrux', points: 40, logo: '' }] }));
db.prepare("INSERT INTO settings(key,value) VALUES('admin_emails',?),('setup_code',?)").run('["demo@example.com"]', '"DEMO"');
// REAL_LOGOS: use the crawler's downloaded logos so sizing can be checked
for (const [id, f] of [['c_fal','73192a3667f3c02d'],['c_tw','0bc6295280758281'],['c_qad','015cb171bd90684e'],['c_vis','98f88ed814ba2db7'],['c_gk','5719a9581544e03d'],['c_org89','27e188a5e6c59f28'],['c_org90','96912c29839af255'],['c_org174','155a41fbb1715522'],['c_nassr','f0ed32125acf7103'],['c_org1','239b2298120f17b4']])
  db.prepare('UPDATE clubs SET logo=? WHERE id=?').run(`/logos/${f}.png`, id);
db.prepare("UPDATE matches SET a_logo='', b_logo=''").run();
globalThis.caches = { default: { match: async () => null, put: async () => {} } };
const realFetch = globalThis.fetch;
globalThis.fetch = async () => new Response('', { status: 404 }); // no outbound network in preview
const { default: worker } = await import('../src/index.js');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const CSP = readFileSync('public/_headers', 'utf8').match(/Content-Security-Policy: (.+)/)[1]; // same policy as production
const ASSETS = { fetch: req => { let p = new URL(req.url).pathname; if (p === '/' || !existsSync(join('public', p))) p = '/index.html';
  return new Response(readFileSync(join('public', p)), { headers: { 'content-type': TYPES[extname(p)] || 'application/octet-stream', 'content-security-policy': CSP } }); } };
createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  const r = await worker.fetch(new Request('http://localhost:8788' + req.url, { method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks) : undefined }), { DB, ASSETS }, { waitUntil() {} });
  const h = Object.fromEntries(r.headers); if (h['set-cookie']) h['set-cookie'] = h['set-cookie'].replace('; Secure', '');
  res.writeHead(r.status, h); res.end(Buffer.from(await r.arrayBuffer()));
}).listen(8788, () => console.log('preview on http://localhost:8788'));
