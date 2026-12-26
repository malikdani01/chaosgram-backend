-- Chaosgram: key-only login (2026-12-26). Additive: no row is changed.
-- Users enter with a key the admin made; there is no public signup.
-- key_lookup = keyed hash (login), key_sealed = encrypted copy (admin "show key").
-- Both use JWT_SECRET, so changing that secret means making new keys.
CREATE TABLE IF NOT EXISTS access_keys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  key_lookup TEXT NOT NULL UNIQUE,
  key_sealed TEXT NOT NULL,
  key_hint TEXT NOT NULL,
  is_banned BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_access_keys_user ON access_keys(user_id);
-- Which key opened a session: NULL = password (admin). Removing a key ends its sessions.
ALTER TABLE refresh_tokens ADD COLUMN IF NOT EXISTS access_key_id TEXT
  REFERENCES access_keys(id) ON DELETE CASCADE;
