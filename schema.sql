PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS panel_state (
  id TEXT PRIMARY KEY NOT NULL,
  epoch TEXT NOT NULL
);

INSERT OR IGNORE INTO panel_state (id, epoch)
VALUES ('main', lower(hex(randomblob(16))));

CREATE TABLE IF NOT EXISTS panel_sessions (
  token_hash TEXT PRIMARY KEY NOT NULL,
  epoch TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS panel_sessions_expiry
ON panel_sessions (expires_at);

CREATE TABLE IF NOT EXISTS panel_login_attempts (
  ip_hash TEXT PRIMARY KEY NOT NULL,
  attempts INTEGER NOT NULL,
  window_started_at INTEGER NOT NULL
);
