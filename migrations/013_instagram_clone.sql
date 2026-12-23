-- Chaosgram: Instagram profile clone (2026-12-23). Additive only.
-- user_api_keys: each user's own Apify / Gemini key, AES-256-GCM encrypted
-- by the API (never returned to the browser, only "added" + last 4 chars).
CREATE TABLE IF NOT EXISTS user_api_keys (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('apify','gemini')),
  key_enc TEXT NOT NULL,
  last4 TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, provider)
);
-- One clone job/state per user: the latest clone request and its result.
CREATE TABLE IF NOT EXISTS instagram_clones (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  ig_username TEXT NOT NULL,
  ig_url TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','error')),
  stage TEXT NOT NULL DEFAULT '',
  error TEXT,
  profile JSONB,
  imported_count INT NOT NULL DEFAULT 0,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Imported posts are ordinary posts marked with where they came from, so a
-- new clone can remove exactly the previous clone's posts and nothing else.
ALTER TABLE posts ADD COLUMN IF NOT EXISTS source TEXT;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS source_id TEXT;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS source_url TEXT;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS ext_likes BIGINT NOT NULL DEFAULT 0;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS ext_comments BIGINT NOT NULL DEFAULT 0;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS ext_meta JSONB;
CREATE INDEX IF NOT EXISTS idx_posts_source ON posts(user_id, source);
-- While a clone is active the profile shows the cloned identity; the
-- account's own login username is never changed.
ALTER TABLE users ADD COLUMN IF NOT EXISTS profile_display_username TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS ig_clone_active BOOLEAN NOT NULL DEFAULT FALSE;
