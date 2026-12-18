import Database from 'better-sqlite3';

export type DB = Database.Database;

/** Each version of the schema: a database at version n has had the first n run. */
export const MIGRATIONS: string[] = [
  `
  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    nickname TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL DEFAULT 'guest',
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    banned_at INTEGER
  );
  CREATE UNIQUE INDEX users_nickname ON users(nickname COLLATE NOCASE);

  CREATE TABLE queue_items (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    source_kind TEXT NOT NULL,
    source_ref TEXT NOT NULL,
    url TEXT,
    play_kind TEXT NOT NULL,
    play_ref TEXT,
    file_path TEXT,
    title TEXT NOT NULL,
    artist TEXT,
    artwork_url TEXT,
    duration_ms INTEGER,
    status TEXT NOT NULL,
    fallback TEXT,
    error TEXT,
    added_at INTEGER NOT NULL,
    started_at INTEGER,
    ended_at INTEGER
  );
  CREATE INDEX queue_items_status ON queue_items(status);
  CREATE INDEX queue_items_user ON queue_items(user_id);

  CREATE TABLE votes (
    queue_item_id INTEGER NOT NULL REFERENCES queue_items(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (queue_item_id, user_id)
  );

  CREATE TABLE skip_votes (
    queue_item_id INTEGER NOT NULL REFERENCES queue_items(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (queue_item_id, user_id)
  );

  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  // The app was renamed from Badger Audio; a party still named after it gets the new name.
  `
  UPDATE settings SET value = '"AudioBadger"' WHERE key = 'partyName' AND value = '"Badger Audio"';
  `,
  // Which pages yt-dlp may open to download a song ('any' or 'known', see media/ytdlp.ts).
  `
  ALTER TABLE queue_items ADD COLUMN sites TEXT NOT NULL DEFAULT 'any';
  `,
  // A file's gain to the party's loudness (media/loudness.ts), in dB; null until it's measured.
  // Files are always evened out now, so the setting that turned it on goes.
  `
  ALTER TABLE queue_items ADD COLUMN gain_db REAL;
  DELETE FROM settings WHERE key = 'normalizeLoudness';
  `,
];

export function openDb(path: string): DB {
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  migrate(db);
  return db;
}

function migrate(db: DB): void {
  const current = db.pragma('user_version', { simple: true }) as number;
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[v]!);
      db.pragma(`user_version = ${v + 1}`);
    })();
  }
}
