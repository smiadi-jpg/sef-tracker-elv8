-- SEF x elv8 platform schema (Cloudflare D1 / SQLite)
-- All timestamps: ISO-8601 UTC strings ("2026-12-15T17:00:00Z") unless noted.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  org TEXT NOT NULL DEFAULT '',
  pass TEXT NOT NULL,              -- pbkdf2$iterations$salt$hash
  role TEXT NOT NULL DEFAULT 'viewer',   -- viewer | editor | admin
  state TEXT NOT NULL DEFAULT 'pending', -- pending | active | rejected | disabled
  perms TEXT NOT NULL DEFAULT '{}',      -- {"pages":[...], "edit":bool} set by the admin
  created TEXT NOT NULL,
  last_seen TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS login_attempts (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  until TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS games (
  id TEXT PRIMARY KEY,          -- cs2, valorant, dota2 ...
  name TEXT NOT NULL,
  ar TEXT NOT NULL DEFAULT '',
  short TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '#6F00FF',
  liquipedia TEXT NOT NULL DEFAULT '',  -- liquipedia wiki slug
  pandascore TEXT NOT NULL DEFAULT '',  -- pandascore videogame slug
  sort INTEGER NOT NULL DEFAULT 100
);

CREATE TABLE IF NOT EXISTS clubs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  ar TEXT NOT NULL DEFAULT '',
  logo TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT 'SA',
  aliases TEXT NOT NULL DEFAULT '[]',   -- JSON array of alternative names (incl. game squads e.g. "Falcons Vega")
  links TEXT NOT NULL DEFAULT '[]',     -- JSON array of URLs
  ids TEXT NOT NULL DEFAULT '{}',       -- JSON {pandascore:[..], liquipedia:{wiki:page}, startgg:[..], faceit:[..], dota:[..]}
  tier INTEGER NOT NULL DEFAULT 3,      -- 1 = flagship (Falcons, Twisted Minds), 2 = pro, 3 = other
  active INTEGER NOT NULL DEFAULT 1,
  source TEXT NOT NULL DEFAULT '',
  updated TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS players (
  id TEXT PRIMARY KEY,
  handle TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  ar TEXT NOT NULL DEFAULT '',
  club_id TEXT REFERENCES clubs(id) ON DELETE SET NULL,
  game TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '',
  nationality TEXT NOT NULL DEFAULT '',
  photo TEXT NOT NULL DEFAULT '',
  links TEXT NOT NULL DEFAULT '[]',
  ids TEXT NOT NULL DEFAULT '{}',
  active INTEGER NOT NULL DEFAULT 1,
  source TEXT NOT NULL DEFAULT '',
  updated TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS players_club ON players(club_id);

CREATE TABLE IF NOT EXISTS tournaments (
  id TEXT PRIMARY KEY,
  ext TEXT UNIQUE,                 -- provider:id, null for manual
  name TEXT NOT NULL,
  ar TEXT NOT NULL DEFAULT '',
  game TEXT NOT NULL DEFAULT '',
  tier TEXT NOT NULL DEFAULT '',
  start_date TEXT NOT NULL DEFAULT '',
  end_date TEXT NOT NULL DEFAULT '',
  venue TEXT NOT NULL DEFAULT '',
  prize TEXT NOT NULL DEFAULT '',
  format TEXT NOT NULL DEFAULT '',
  stream TEXT NOT NULL DEFAULT '',
  logo TEXT NOT NULL DEFAULT '',
  image TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'upcoming',  -- upcoming | live | done
  standings TEXT NOT NULL DEFAULT '[]',     -- JSON [{name, club_id, rank, points, ...}]
  source TEXT NOT NULL DEFAULT 'manual',
  source_url TEXT NOT NULL DEFAULT '',
  locked INTEGER NOT NULL DEFAULT 0,        -- 1 = edited by an admin; sync will not overwrite
  updated TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tournaments_dates ON tournaments(start_date, end_date);

CREATE TABLE IF NOT EXISTS tournament_clubs (
  tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  club_id TEXT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  placement TEXT NOT NULL DEFAULT '',
  prize TEXT NOT NULL DEFAULT '',
  roster TEXT NOT NULL DEFAULT '[]',  -- JSON array of player handles
  PRIMARY KEY (tournament_id, club_id)
);
CREATE INDEX IF NOT EXISTS tc_club ON tournament_clubs(club_id);

CREATE TABLE IF NOT EXISTS matches (
  id TEXT PRIMARY KEY,
  ext TEXT UNIQUE,
  tournament_id TEXT REFERENCES tournaments(id) ON DELETE SET NULL,
  game TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL,                       -- scheduled start (UTC)
  status TEXT NOT NULL DEFAULT 'upcoming',-- upcoming | live | done | postponed | cancelled
  a_name TEXT NOT NULL,
  a_club TEXT REFERENCES clubs(id) ON DELETE SET NULL,
  a_logo TEXT NOT NULL DEFAULT '',
  b_name TEXT NOT NULL,
  b_club TEXT REFERENCES clubs(id) ON DELETE SET NULL,
  b_logo TEXT NOT NULL DEFAULT '',
  sa INTEGER,
  sb INTEGER,
  best_of INTEGER,
  stage TEXT NOT NULL DEFAULT '',
  stream TEXT NOT NULL DEFAULT '',
  maps TEXT NOT NULL DEFAULT '[]',
  source TEXT NOT NULL DEFAULT 'manual',
  source_url TEXT NOT NULL DEFAULT '',
  locked INTEGER NOT NULL DEFAULT 0,
  updated TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS matches_at ON matches(at);
CREATE INDEX IF NOT EXISTS matches_status ON matches(status);
CREATE INDEX IF NOT EXISTS matches_a ON matches(a_club);
CREATE INDEX IF NOT EXISTS matches_b ON matches(b_club);
CREATE INDEX IF NOT EXISTS matches_t ON matches(tournament_id);

CREATE TABLE IF NOT EXISTS achievements (
  id TEXT PRIMARY KEY,
  ext TEXT UNIQUE,
  club_id TEXT REFERENCES clubs(id) ON DELETE CASCADE,
  player_id TEXT REFERENCES players(id) ON DELETE CASCADE,
  tournament_id TEXT REFERENCES tournaments(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  game TEXT NOT NULL DEFAULT '',
  placement TEXT NOT NULL DEFAULT '',
  prize TEXT NOT NULL DEFAULT '',
  date TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual',
  source_url TEXT NOT NULL DEFAULT '',
  locked INTEGER NOT NULL DEFAULT 0,
  updated TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ach_club ON achievements(club_id);
CREATE INDEX IF NOT EXISTS ach_player ON achievements(player_id);
CREATE INDEX IF NOT EXISTS ach_date ON achievements(date);

CREATE TABLE IF NOT EXISTS tracked (            -- extra things an admin asks the sync to follow
  id TEXT PRIMARY KEY,                          -- e.g. faceit:championship:<id>, startgg:tournament:<slug>, liquipedia:valorant:<page>
  label TEXT NOT NULL DEFAULT '',
  game TEXT NOT NULL DEFAULT '',
  created TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  source TEXT NOT NULL,
  ok INTEGER NOT NULL,
  message TEXT NOT NULL DEFAULT '',
  changed INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  user_id TEXT,
  action TEXT NOT NULL,
  ref TEXT NOT NULL DEFAULT ''
);
