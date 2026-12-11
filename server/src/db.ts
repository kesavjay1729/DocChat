import { DatabaseSync } from "node:sqlite";

export const db = new DatabaseSync(process.env.DB_PATH ?? "./data.db");

db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA secure_delete = ON; -- overwrite deleted rows on disk, so deleted documents are really gone

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  pw_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  replaces_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('processing','ready','failed')),
  error TEXT,
  summary TEXT,
  warnings TEXT,            -- JSON string[]: e.g. embedded instructions aimed at AI
  pages INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS documents_user ON documents(user_id);

CREATE TABLE IF NOT EXISTS chunks (
  id INTEGER PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  page INTEGER,
  idx INTEGER NOT NULL,
  text TEXT NOT NULL,
  embedding BLOB NOT NULL
);
CREATE INDEX IF NOT EXISTS chunks_user ON chunks(user_id);
CREATE INDEX IF NOT EXISTS chunks_doc ON chunks(document_id);

-- Keyword index; rowid = chunks.id. Kept in sync by triggers so a cascade delete also clears it.
CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(text, user_id UNINDEXED, tokenize = 'porter unicode61');
CREATE TRIGGER IF NOT EXISTS chunks_ai AFTER INSERT ON chunks BEGIN
  INSERT INTO chunks_fts(rowid, text, user_id) VALUES (new.id, new.text, new.user_id);
END;
CREATE TRIGGER IF NOT EXISTS chunks_ad AFTER DELETE ON chunks BEGIN
  DELETE FROM chunks_fts WHERE rowid = old.id;
END;

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user','assistant')),
  content TEXT NOT NULL,
  citations TEXT,           -- JSON Citation[] (assistant only)
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS messages_user ON messages(user_id, created_at);

-- Which documents an answer drew on, so deleting a document also deletes answers quoting it.
CREATE TABLE IF NOT EXISTS message_sources (
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL,
  PRIMARY KEY (message_id, document_id)
);
`);

// Ingestion runs in-process; anything still "processing" at boot was interrupted.
db.prepare(`UPDATE documents SET status='failed', error='Interrupted by server restart, please re-upload' WHERE status='processing'`).run();

export function tx<T>(fn: () => T): T {
  db.exec("BEGIN");
  try {
    const r = fn();
    db.exec("COMMIT");
    return r;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

/**
 * After deleting user content: drop deleted terms from FTS index segments, then checkpoint and truncate the WAL.
 * secure_delete zeroes freed pages in the main file, but old copies of the rows live on in the WAL until it's reset.
 */
export function purge() {
  db.exec("INSERT INTO chunks_fts(chunks_fts) VALUES('optimize')");
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
}
