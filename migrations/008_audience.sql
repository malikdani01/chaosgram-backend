-- Chaosgram: dashboard Audience (2026-12-21). Real going forward, empty now.
-- follow_events: unfollows used to just DELETE the follows row, so history
-- was lost. followed_at on an unfollow says when that follow began, which
-- lets the dashboard rebuild honest follows/unfollows/net for a period.
-- city is optional and self-declared like country (006); language is the
-- phone's own language tag (navigator.language, e.g. en-IN), saved by the
-- app. Both are private: only aggregates of 3+ followers ever leave the API.
CREATE TABLE IF NOT EXISTS follow_events (
  id TEXT PRIMARY KEY,
  follower_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  following_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('follow','unfollow')),
  followed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_follow_events_following_created
  ON follow_events(following_id, created_at);
ALTER TABLE users ADD COLUMN IF NOT EXISTS city TEXT
  CHECK (city IS NULL OR char_length(city) BETWEEN 1 AND 60);
ALTER TABLE users ADD COLUMN IF NOT EXISTS language TEXT
  CHECK (language IS NULL OR char_length(language) BETWEEN 1 AND 20);
