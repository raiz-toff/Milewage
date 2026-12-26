-- Assistant access tokens (mwa_...) and mutation audit log for the rebuilt MCP module.
-- Numbered 0006 so servers that already ran 0001..0005_drop_mcp migrate forward cleanly.
CREATE TABLE mcp_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('read', 'write', 'admin')),
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  last_used_at INTEGER,
  revoked_at INTEGER
);
CREATE INDEX mcp_tokens_user_idx ON mcp_tokens(user_id);

CREATE TABLE mcp_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_id INTEGER NOT NULL REFERENCES mcp_tokens(id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  tool TEXT NOT NULL,
  scope TEXT NOT NULL,
  outcome TEXT NOT NULL,
  target TEXT,
  args TEXT NOT NULL
);
CREATE INDEX mcp_audit_user_id_idx ON mcp_audit(user_id, id DESC);
CREATE INDEX mcp_audit_at_idx ON mcp_audit(at);
