// Keep this bootstrap schema aligned with migrations/0001_admin.sql.
// Each statement is safe to run against an existing database.
export const DATABASE_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS storage_configs (
    id TEXT PRIMARY KEY,
    repo TEXT NOT NULL,
    revision TEXT NOT NULL DEFAULT 'main',
    private INTEGER NOT NULL CHECK (private IN (0, 1)),
    token_encrypted TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS site_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    current_config_id TEXT REFERENCES storage_configs(id),
    upload_password_hash TEXT NOT NULL DEFAULT ''
  )`,
  `INSERT OR IGNORE INTO site_settings (id) VALUES (1)`,
  `CREATE TABLE IF NOT EXISTS admin_users (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS admin_sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES admin_users(id),
    expires_at INTEGER NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS admin_sessions_expiry ON admin_sessions(expires_at)`,
  `CREATE TABLE IF NOT EXISTS files (
    id TEXT PRIMARY KEY,
    path TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    size INTEGER NOT NULL CHECK (size > 0),
    type TEXT NOT NULL,
    created_at TEXT NOT NULL,
    upload_ip TEXT NOT NULL,
    config_id TEXT NOT NULL REFERENCES storage_configs(id)
  )`,
  `CREATE INDEX IF NOT EXISTS files_created_at ON files(created_at DESC, id DESC)`,
  `CREATE TABLE IF NOT EXISTS upload_records (
    id TEXT PRIMARY KEY,
    path TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    size INTEGER NOT NULL CHECK (size > 0),
    type TEXT NOT NULL,
    created_at TEXT NOT NULL,
    upload_ip TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS upload_records_created_at ON upload_records(created_at DESC, id DESC)`,
];
