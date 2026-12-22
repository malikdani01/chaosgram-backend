-- Chaosgram: insights editor (2026-12-22). The owner's own hand-entered
-- numbers for one post/reel, kept APART from the tracked data: the real
-- figures in posts/post_view_events/... are never touched, so "Reset to
-- real data" is always possible. data is validated by the API (src/api.js
-- sanitizeInsights) before it is written. One current row per post; every
-- save also appends a history row (audit trail, newest wins).
CREATE TABLE IF NOT EXISTS post_insights_custom (
  post_id TEXT PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  data JSONB NOT NULL DEFAULT '{}'::jsonb,
  thumb_url TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS post_insights_custom_history (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  data JSONB NOT NULL,
  thumb_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_post_insights_custom_history_post
  ON post_insights_custom_history(post_id, created_at DESC);
