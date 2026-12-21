-- Chaosgram: story views + share events (dashboard Performance, 2026-12-21)
-- Real tracked events only, starting EMPTY: nothing before this migration is
-- invented. Story rows expire and can be deleted, so a view event keeps the
-- owner id itself (story_id is plain text, no FK) -- deleting a story must
-- not erase the views it honestly got. is_follower is a view-time snapshot,
-- same as post_view_events. Shares were a bare counter (002); events now sit
-- beside it so the dashboard can answer "shares in the last 30 days", while
-- posts.shares_count stays the all-time total.
CREATE TABLE IF NOT EXISTS story_view_events (
  id TEXT PRIMARY KEY,
  story_id TEXT NOT NULL,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  is_follower BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_story_view_events_owner_created
  ON story_view_events(owner_id, created_at);
CREATE INDEX IF NOT EXISTS idx_story_view_events_debounce
  ON story_view_events(user_id, story_id, created_at DESC);
CREATE TABLE IF NOT EXISTS post_share_events (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_post_share_events_post_created
  ON post_share_events(post_id, created_at);
