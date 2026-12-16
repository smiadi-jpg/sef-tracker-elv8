// Local end-to-end test: runs the Worker against SQLite (D1 shim) with mocked provider APIs.
// node --experimental-sqlite test/run.mjs
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const db = new DatabaseSync(':memory:');
db.exec(readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf8'));
// seed is loaded by the worker itself on first /api/me

// --- minimal D1 shim
class Stmt {
  constructor(sql, args = []) { this.sql = sql; this.args = args; }
  bind(...a) { for (const x of a) if (x === undefined) throw new Error('D1_TYPE_ERROR undefined bind: ' + this.sql.slice(0, 80)); return new Stmt(this.sql, a); }
  async first() { return db.prepare(this.sql).get(...this.args) ?? null; }
  async all() { return { results: db.prepare(this.sql).all(...this.args) }; }
  async run() { const r = db.prepare(this.sql).run(...this.args); return { meta: { changes: Number(r.changes) } }; }
}
const DB = { prepare: sql => new Stmt(sql), batch: async list => Promise.all(list.map(s => s.run())) };

// --- mocked network
const PS_MATCH = {
  id: 9001, status: 'running', begin_at: new Date().toISOString(), scheduled_at: new Date().toISOString(), number_of_games: 3,
  opponents: [{ opponent: { id: 501, name: 'Team Falcons', location: 'SA', image_url: 'https://x/fal.png' } }, { opponent: { id: 502, name: 'Natus Vincere', location: 'UA', image_url: '' } }],
  results: [{ team_id: 501, score: 1 }, { team_id: 502, score: 0 }], videogame: { slug: 'cs-go' }, league: { name: 'BLAST Premier', image_url: '' },
  serie: { full_name: 'World Final 2026', tier: 's' }, serie_id: 77, tournament: { id: 88, name: 'Playoffs' }, streams_list: [{ main: true, raw_url: 'https://twitch.tv/blast' }], games: [],
};
const PS_UNKNOWN_SA = { ...PS_MATCH, id: 9002, opponents: [{ opponent: { id: 601, name: 'Brand New Saudi Org', location: 'SA', image_url: '' } }, { opponent: { id: 602, name: 'G2', location: 'DE' } }], results: [] };
const PS_FOREIGN_VISION = { ...PS_MATCH, id: 9003, opponents: [{ opponent: { id: 701, name: 'Vision', location: 'BR' } }, { opponent: { id: 702, name: 'Other', location: 'BR' } }] };
globalThis.fetch = async (u) => {
  u = String(u);
  if (u.includes('api.pandascore.co/matches/running')) return Response.json([PS_MATCH, PS_UNKNOWN_SA, PS_FOREIGN_VISION]);
  if (u.includes('api.pandascore.co')) return Response.json([]);
  if (u.includes('api.opendota.com/api/live')) return Response.json([]);
  if (u.includes('assets.example/logo.png')) return new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'content-type': 'image/png' } });
  return new Response('nope', { status: 404 });
};
globalThis.caches = { default: { match: async () => null, put: async () => {} } };

const { default: worker } = await import('../src/index.js');
const future = new Date(Date.now() + 5 * 3600e3).toISOString().replace(/\.\d+Z/, 'Z');
const SNAP = {
  generated: '2026-12-16T01:00:00Z',
  teams: [
    { wiki: 'counterstrike', page: 'Team Falcons', name: 'Team Falcons', saudi: true, disbanded: false, logo: '/logos/abc.png', links: ['https://x.com/FalconsEsport'],
      players: [{ id: 'NiKo', name: 'Nikola Kovač', flag: 'ba', role: '', link: 'NiKo' }, { id: 'm0NESY', name: '', flag: 'ru', role: '', link: 'm0NESY' }] },
    { wiki: 'valorant', page: 'Nasr Esports', name: 'Nasr Esports', saudi: true, disbanded: false, logo: '/logos/nasr.png', links: [], players: [{ id: 'Abu', name: 'Abdullah', flag: 'sa', role: 'IGL', link: 'Abu' }] },
  ],
  tournaments: [
    { key: 'counterstrike:BLAST/Premier/2026/World_Final', wiki: 'counterstrike', page: 'BLAST/Premier/2026/World_Final', name: 'BLAST Premier World Final 2026', sdate: '2026-12-10', edate: '2026-12-20', prize: '$1,000,000', tier: '1', type: 'Offline', location: 'Abu Dhabi', logo: '', saudi: [{ name: 'Team Falcons', place: '', prize: '' }], pages: [] },
    { key: 'valorant:Saudi_League/2025', wiki: 'valorant', page: 'Saudi_League/2025', name: 'Saudi League 2025', sdate: '2025-03-01', edate: '2025-04-01', prize: '', tier: '3', saudi: [{ name: 'Nasr Esports', place: '1', prize: '$20,000' }], pages: [] },
  ],
  matches: [
    { id: 'counterstrike:aaa', wiki: 'counterstrike', tournament: 'counterstrike:BLAST/Premier/2026/World_Final', page: 'BLAST/Premier/2026/World_Final', date: future, finished: false, bestof: 3,
      opp: [{ name: 'Team Falcons', score: null }, { name: 'Natus Vincere', score: null }], maps: [], stream: 'https://twitch.tv/blast' },
    { id: 'counterstrike:bbb', wiki: 'counterstrike', tournament: 'counterstrike:BLAST/Premier/2026/World_Final', page: 'BLAST/Premier/2026/World_Final/Groups', date: '2026-12-12T15:00:00Z', finished: true, bestof: 3,
      opp: [{ name: 'Vitality', score: 1 }, { name: 'Team Falcons', score: 2 }], maps: [{ map: 'Mirage', s1: 13, s2: 9, winner: '1' }], stream: '' },
  ],
};
const norm2 = s => String(s).toLowerCase().replace(/\b(team|esports?|gaming|club)\b/g, '').replace(/[^a-z0-9]+/g, '');
const FILES = {
  '/data/lp/manifest.json': { generated: SNAP.generated, parts: ['teams-0.json', 'tournaments-0.json', 'matches-0.json'],
    active: [...SNAP.tournaments.flatMap(t => t.saudi.map(x => x.name)), ...SNAP.matches.flatMap(m => m.opp.map(o => o.name))],
    logos: Object.fromEntries(SNAP.teams.map(t => [norm2(t.name), t.logo])) },
  '/data/lp/teams-0.json': { kind: 'teams', items: SNAP.teams },
  '/data/lp/tournaments-0.json': { kind: 'tournaments', items: SNAP.tournaments },
  '/data/lp/matches-0.json': { kind: 'matches', items: SNAP.matches },
};
const env = { DB, ASSETS: { fetch: req => FILES[new URL(req.url).pathname] ? Response.json(FILES[new URL(req.url).pathname]) : new Response('<html>', { headers: { 'content-type': 'text/html' } }) }, PANDASCORE_TOKEN: 'test' };
const ctx = { waitUntil: p => p };
let cookie = '';
async function call(path, { method = 'GET', body, ck = cookie, origin } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (ck) headers.cookie = ck;
  if (origin) headers.origin = origin;
  const r = await worker.fetch(new Request('https://sef.test' + path, { method, headers, body: body ? JSON.stringify(body) : undefined }), env, ctx);
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  const ct = r.headers.get('content-type') || '';
  return { status: r.status, data: ct.includes('json') ? await r.json() : await r.text(), headers: r.headers };
}

// 1) not signed in
assert.equal((await call('/api/overview')).status, 401);
assert.equal((await call('/api/me')).data.needsSetup, true);

// 2) admin bootstrap with setup code
db.prepare("INSERT INTO settings(key,value) VALUES('admin_emails',?),('setup_code',?)").run(JSON.stringify(['boss@example.com']), JSON.stringify('CODE-123'));
assert.equal((await call('/api/auth/signup', { method: 'POST', body: { name: 'Boss', email: 'boss@example.com', password: 'password123' } })).data.error, 'setup_code_required');
let r = await call('/api/auth/signup', { method: 'POST', body: { name: 'Boss', email: 'Boss@example.com', password: 'password123', setup: 'CODE-123' } });
assert.equal(r.status, 201); assert.equal(r.data.state, 'active');
const admin = cookie;
assert.equal((await call('/api/me')).data.user.role, 'admin');
assert.equal(db.prepare("SELECT COUNT(*) n FROM settings WHERE key='setup_code'").get().n, 0, 'setup code is single-use');

// 3) a normal sign-up waits for approval
cookie = '';
r = await call('/api/auth/signup', { method: 'POST', body: { name: 'Viewer', email: 'v@example.com', org: 'SEF', password: 'password123' } });
assert.equal(r.data.state, 'pending');
assert.equal((await call('/api/auth/login', { method: 'POST', body: { email: 'v@example.com', password: 'password123' } })).data.error, 'pending_approval');
assert.equal((await call('/api/auth/login', { method: 'POST', body: { email: 'v@example.com', password: 'wrong' } })).status, 401);
cookie = admin;
const users = (await call('/api/admin/users')).data.users;
const v = users.find(u => u.email === 'v@example.com');
assert.equal((await call(`/api/admin/users/${v.id}`, { method: 'POST', body: { state: 'active' } })).status, 200);
cookie = '';
assert.equal((await call('/api/auth/login', { method: 'POST', body: { email: 'v@example.com', password: 'password123' } })).status, 200);
const viewer = cookie;
assert.equal((await call('/api/admin/users')).status, 403, 'viewer cannot manage members');
assert.equal((await call('/api/overview', { origin: 'https://evil.test', method: 'POST' })).status, 403, 'cross-origin POST blocked');

// 4) read API on seeded data
r = await call('/api/overview');
assert.equal(r.status, 200); console.log('overview counts', r.data.counts, 'recent', r.data.recent.length);
r = await call('/api/clubs'); assert.ok(r.data.clubs.length >= 38);
assert.ok(['active', 'unknown', 'inactive'].includes(r.data.clubs[0].state));
r = await call('/api/clubs/c_fal'); assert.equal(r.data.club.name, 'Team Falcons'); console.log('falcons players', r.data.players.length, 'achievements', r.data.achievements.length);
r = await call('/api/tournaments'); console.log('tournaments', r.data.tournaments.map(t => `${t.name} [${t.status}] clubs=${t.clubs.length}`));
r = await call('/api/tournaments/t_pgc'); assert.ok(r.data.clubs.find(c => c.id === 'c_tw' && c.placement === '1'));
r = await call('/api/achievements?year=2026'); assert.ok(r.data.achievements.length >= 5);
r = await call('/api/players'); assert.ok(r.data.players.length > 20);
r = await call('/api/search?q=falc'); assert.ok(r.data.clubs.length);
r = await call(`/api/matches?from=2026-12-01T00:00:00Z&to=2026-12-20T00:00:00Z&club=c_tw`); assert.ok(r.data.matches.length);

// 5) sync: PandaScore live match -> Falcons live, unknown Saudi org auto-added, foreign "Vision" ignored
cookie = admin;
r = await call('/api/admin/sync', { method: 'POST', body: {} });
console.log('sync', r.data.results);
assert.ok(r.data.results.every(x => x.ok), 'all jobs ok');
r = await call('/api/overview');
assert.ok(r.data.live.length >= 1, 'Saudi live matches');
const fal = r.data.live.find(m => m.a.club === 'c_fal');
assert.equal(fal.a.score, 1); assert.equal(fal.game, 'cs2'); assert.ok(/BLAST Premier\W+World Final 2026/.test(fal.tournament.name), 'tournament: ' + fal.tournament.name);
assert.ok(!db.prepare("SELECT 1 FROM clubs WHERE name='Brand New Saudi Org'").get(), 'PandaScore never creates clubs by itself');
assert.ok(!r.data.live.find(m => m.a.name === 'Vision'), 'foreign Vision not matched');
assert.deepEqual(JSON.parse(db.prepare("SELECT ids FROM clubs WHERE id='c_fal'").get().ids).pandascore, [501], 'provider id remembered');

// 5b) Liquipedia snapshot ingest (no key)
for (let i = 0; i < 6; i++) await call('/api/admin/sync', { method: 'POST', body: { only: 'liquipedia.snapshot' } });
{
  const fal = db.prepare("SELECT logo, links FROM clubs WHERE id='c_fal'").get();
  assert.equal(fal.logo, '/logos/abc.png', 'Liquipedia logo applied');
  assert.ok(db.prepare("SELECT 1 FROM players WHERE handle='NiKo' AND club_id='c_fal'").get(), 'roster synced');
  const nasr = db.prepare("SELECT id FROM clubs WHERE name='Nasr Esports'").get();
  assert.ok(nasr, 'new Saudi club created from Liquipedia');
  assert.ok(db.prepare("SELECT 1 FROM achievements WHERE club_id=? AND placement='1'").get(nasr.id), 'placement became achievement');
  const ms = db.prepare("SELECT status,sa,sb,maps,b_club,a_club FROM matches WHERE source='liquipedia' ORDER BY at").all();
  assert.equal(ms.length, 2);
  assert.equal(ms[0].status, 'done'); assert.equal(ms[0].sb, 2); assert.equal(ms[0].b_club, 'c_fal');
  assert.equal(JSON.parse(ms[0].maps)[0].map, 'Mirage');
  assert.equal(ms[1].status, 'upcoming');
  const st = JSON.parse(db.prepare("SELECT value FROM settings WHERE key='lp_snap'").get().value);
  assert.equal(st.part, 3);
  assert.equal((await call('/data/lp/manifest.json')).status, 404, 'snapshot not public');
}

// 6) admin edit locks a synced match; next sync does not overwrite
const mid = fal.id;
await call(`/api/admin/matches/${mid}`, { method: 'POST', body: { ...db.prepare('SELECT * FROM matches WHERE id=?').get(mid), sa: 2, sb: 0, status: 'done', at: fal.at } });
await call('/api/admin/sync', { method: 'POST', body: { only: 'pandascore.live' } });
const after = db.prepare('SELECT sa,status,locked FROM matches WHERE id=?').get(mid);
assert.deepEqual({ ...after }, { sa: 2, status: 'done', locked: 1 });

// 7) manual tournament + match + achievement
r = await call('/api/admin/tournaments', { method: 'POST', body: { name: 'Saudi eLeague 2027 — Major 1', game: 'valorant', start_date: '2027-01-10', end_date: '2027-01-14', status: 'upcoming' } });
const tid = r.data.id;
r = await call('/api/admin/matches', { method: 'POST', body: { tournament_id: tid, game: 'valorant', at: '2027-01-10T15:00:00.000Z', a_name: 'Al Qadsiah', a_club: 'c_qad', b_name: 'Team Vision', b_club: 'c_vis', status: 'upcoming' } });
assert.equal(r.status, 200);
r = await call('/api/tournaments/' + tid); assert.equal(r.data.clubs.length, 2);
r = await call('/api/admin/achievements', { method: 'POST', body: { title: 'Test Cup', club_id: 'c_qad', placement: '1', date: '2026-12-01', game: 'rl' } });
assert.equal(r.status, 200);
assert.equal((await call('/api/admin/achievements', { method: 'POST', body: { title: 'x', date: 'bad' } })).data.error, 'bad_date');

// 8) tracking ids
assert.equal((await call('/api/admin/tracked', { method: 'POST', body: { id: 'faceit:not-a-uuid' } })).status, 422);
assert.equal((await call('/api/admin/tracked', { method: 'POST', body: { id: 'startgg:tournament/saudi-fgc-weekly-12' } })).status, 200);

// 8b) per-member permissions
{
  const vid = db.prepare("SELECT id FROM users WHERE email='v@example.com'").get().id;
  await call(`/api/admin/users/${vid}`, { method: 'POST', body: { perms: { pages: ['matches', 'clubs'], edit: false } } });
  cookie = viewer;
  assert.equal((await call('/api/achievements')).status, 403, 'page hidden from member');
  assert.equal((await call('/api/clubs')).status, 200);
  assert.deepEqual((await call('/api/me')).data.user.perms.pages, ['matches', 'clubs']);
  assert.equal((await call('/api/me', { method: 'POST', body: { name: 'New Name' } })).status, 200);
  assert.equal((await call('/api/me')).data.user.name, 'New Name');
  assert.equal((await call('/api/admin/clubs')).status, 403, 'no edit rights');
  cookie = admin;
  await call(`/api/admin/users/${vid}`, { method: 'POST', body: { perms: { pages: ['matches', 'clubs', 'achievements', 'players', 'tournaments', 'calendar'], edit: true } } });
  cookie = viewer;
  assert.equal((await call('/api/admin/clubs')).status, 200, 'edit rights granted');
  assert.equal((await call('/api/admin/users')).status, 403, 'members stay admin-only');
  cookie = admin;
}
// 8c) sub-team merge + office endpoint + solo Saudi player
{
  db.prepare("INSERT INTO clubs(id,name,aliases,links,ids,tier,active,source,updated) VALUES('c_sub','Team Falcons PH','[]','[]','{}',3,1,'test','x')").run();
  db.prepare("INSERT INTO matches(id,game,at,status,a_name,a_club,b_name,source,updated) VALUES('m_sub','mlbb','2026-12-10T10:00:00Z','done','Team Falcons PH','c_sub','RRQ','manual','x')").run();
  await call('/api/admin/sync', { method: 'POST', body: { only: 'housekeeping' } });
  assert.ok(!db.prepare("SELECT 1 FROM clubs WHERE id='c_sub'").get(), 'sub-team merged');
  assert.equal(db.prepare("SELECT a_club FROM matches WHERE id='m_sub'").get().a_club, 'c_fal');
  assert.ok(JSON.parse(db.prepare("SELECT aliases FROM clubs WHERE id='c_fal'").get().aliases).includes('Team Falcons PH'));
  const o = await call('/api/office'); assert.equal(o.status, 200); assert.ok(Array.isArray(o.data.titles));
  db.prepare("INSERT INTO matches(id,game,at,status,a_name,b_name,a_flag,saudi,source,updated) VALUES('m_solo','fighting',?,'upcoming','SoloSaudi','Opponent','sa',1,'manual','x')").run(future);
  const ov = await call('/api/overview'); assert.ok(ov.data.upcoming.some(m => m.a.name === 'SoloSaudi' && m.a.flag === 'sa'), 'solo Saudi player listed');
}
// 9) image proxy needs a session and only returns images
cookie = '';
assert.equal((await call('/img?u=' + encodeURIComponent('https://assets.example/logo.png'))).status, 401);
cookie = viewer;
r = await call('/img?u=' + encodeURIComponent('https://assets.example/logo.png'));
assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'image/png');
assert.equal((await call('/img?u=' + encodeURIComponent('https://assets.example/page.html'))).status, 404);

// 10) cron handler + housekeeping
await worker.scheduled({}, env, { waitUntil: async p => p });
// 10b) legacy account from v1 upgrades on first login
{
  const { webcrypto } = await import('node:crypto');
  const enc = new TextEncoder();
  const k = await webcrypto.subtle.importKey('raw', enc.encode('oldpass99'), 'PBKDF2', false, ['deriveBits']);
  const bits = await webcrypto.subtle.deriveBits({ name: 'PBKDF2', salt: enc.encode('sef-tracker-v1/old@example.com'), iterations: 600000, hash: 'SHA-256' }, k, 256);
  const client = Buffer.from(bits).toString('hex');
  const salt = 'abc-salt';
  const h = webcrypto.subtle.digest('SHA-256', enc.encode(salt + client)).then(b => Buffer.from(b).toString('hex'));
  db.prepare("INSERT INTO users(id,email,name,org,pass,role,state,created) VALUES('owner','old@example.com','Old','elv8',?,'admin','active','2026-12-15T00:00:00Z')").run('legacy$' + salt + ':' + await h);
  cookie = '';
  assert.equal((await call('/api/auth/login', { method: 'POST', body: { email: 'old@example.com', password: 'oldpass99' } })).data.error, 'legacy_hash_required');
  assert.equal((await call('/api/auth/login', { method: 'POST', body: { email: 'old@example.com', password: 'oldpass99', legacy: '0'.repeat(64) } })).status, 401);
  assert.equal((await call('/api/auth/login', { method: 'POST', body: { email: 'old@example.com', password: 'oldpass99', legacy: client } })).status, 200);
  assert.ok(db.prepare("SELECT pass FROM users WHERE id='owner'").get().pass.startsWith('pbkdf2$'));
  cookie = '';
  assert.equal((await call('/api/auth/login', { method: 'POST', body: { email: 'old@example.com', password: 'oldpass99' } })).status, 200, 'normal login after upgrade');
}
// 11) logout
assert.equal((await call('/api/auth/logout', { method: 'POST', body: {} })).status, 200);
assert.equal((await call('/api/overview', { ck: cookie })).status, 401);
console.log('\nALL TESTS PASSED');
