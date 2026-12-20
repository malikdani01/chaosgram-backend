-- Chaosgram: post/reel insights (real tracked events only, no invented numbers)
-- Idempotent-safe: safe to re-run by hand, though the boot migrator
-- (src/db.js) records each filename in schema_migrations and runs it once.
--
-- Why new tables when 005 already has post_views? That table is debounce
-- state only: one row per viewer+post holding the LAST counted view, so it
-- cannot answer "views per day", "which page did views come from" or "were
-- they followers at the time". These tables are the history, and they start
-- EMPTY: views counted before this migration exist only as the
-- posts.view_count total, which the insights endpoint reports honestly as
-- legacy_views instead of fabricating events for them.
--
-- source is the page the view/session started on. The API normalises
-- anything unrecognised to 'unknown' (see src/api.js), and the CHECK keeps
-- the column to that same small vocabulary. Widen both together if a new
-- page ever needs its own name.

-- One row per COUNTED view (i.e. only when the hourly debounce in
-- POST /posts/:id/view lets a view through, so rows here and increments of
-- posts.view_count stay 1:1 from now on). is_follower is a snapshot taken at
-- view time -- following the author later does not rewrite past views. The
-- author's own counted views are included with is_follower = FALSE (nobody
-- can follow themselves), under the same hourly debounce as everyone else.
CREATE TABLE IF NOT EXISTS post_view_events (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source TEXT NOT NULL DEFAULT 'unknown'
    CHECK (source IN ('reels','explore','profile','home','posts','detail','unknown')),
  is_follower BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- The insights read: one post's events in time order (also serves the cascade).
CREATE INDEX IF NOT EXISTS idx_post_view_events_post_created
  ON post_view_events(post_id, created_at);
CREATE INDEX IF NOT EXISTS idx_post_view_events_user ON post_view_events(user_id);

-- One row per playback session, keyed by the CLIENT's session id so the
-- player can report progress repeatedly (every few seconds, on pause, on
-- scroll-away) and each report just upserts the same row. watched_seconds is
-- cumulative time actually playing, max_progress the furthest point reached
-- (0..1 of the video), duration_seconds the video's length as the player
-- knows it. The API clamps all three and never lets watched/max_progress go
-- backwards, so out-of-order reports cannot shrink a session.
CREATE TABLE IF NOT EXISTS post_watch_sessions (
  id TEXT PRIMARY KEY, -- client-generated session id
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source TEXT NOT NULL DEFAULT 'unknown'
    CHECK (source IN ('reels','explore','profile','home','posts','detail','unknown')),
  watched_seconds DOUBLE PRECISION NOT NULL DEFAULT 0
    CHECK (watched_seconds >= 0 AND watched_seconds <= 86400),
  max_progress DOUBLE PRECISION NOT NULL DEFAULT 0
    CHECK (max_progress >= 0 AND max_progress <= 1),
  duration_seconds DOUBLE PRECISION NOT NULL DEFAULT 0
    CHECK (duration_seconds >= 0 AND duration_seconds <= 86400),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_post_watch_sessions_post ON post_watch_sessions(post_id);
CREATE INDEX IF NOT EXISTS idx_post_watch_sessions_user ON post_watch_sessions(user_id);

-- Profile opens. post_id is the post the visitor came from when the client
-- knows it (tapping the author on a reel/post), NULL for a direct profile
-- open -- so a post's "profile visits" is only ever visits actually
-- attributed to it. The API ignores self-visits, drops a post_id that does
-- not belong to the profile, and records at most one visit per
-- visitor+profile+post per hour.
CREATE TABLE IF NOT EXISTS profile_visits (
  id TEXT PRIMARY KEY,
  visitor_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  profile_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id TEXT REFERENCES posts(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_profile_visits_post ON profile_visits(post_id);
CREATE INDEX IF NOT EXISTS idx_profile_visits_profile_created
  ON profile_visits(profile_user_id, created_at DESC);
-- The hourly debounce lookup.
CREATE INDEX IF NOT EXISTS idx_profile_visits_debounce
  ON profile_visits(visitor_id, profile_user_id, post_id, created_at DESC);

-- Which post a follow came from, when the client says so and the post really
-- belongs to the person being followed (otherwise NULL). Set only when the
-- follow row is first created: re-following later from another post does not
-- re-attribute an existing follow. ON DELETE SET NULL, not CASCADE --
-- deleting a post must never unfollow anybody.
ALTER TABLE follows ADD COLUMN IF NOT EXISTS source_post_id TEXT
  REFERENCES posts(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_follows_source_post ON follows(source_post_id);

-- Where in the video (0..1) a like happened, when the client knows it (a
-- like from a grid/photo, or any like made before this migration, is NULL --
-- honestly unknown, never guessed). Written on insert only.
ALTER TABLE likes ADD COLUMN IF NOT EXISTS video_progress DOUBLE PRECISION
  CHECK (video_progress IS NULL OR (video_progress >= 0 AND video_progress <= 1));

-- Optional, self-declared demographics for the audience section of insights.
-- All nullable, all clearable, none required to use the app: birth YEAR only
-- (never a full date of birth), a gender the user picks themselves including
-- 'prefer_not', and a free-text country. These are PRIVATE: publicUser()
-- whitelists its fields and does not include them, so no profile, search,
-- post or follower list ever exposes them -- only the signed-in user's own
-- /auth/me and profile-edit responses carry them back. Insights only ever
-- returns aggregates over a post's viewers, and only when at least 3 viewers
-- supplied that dimension (see src/api.js). The API validates birth_year
-- against the current year; the CHECK here is just a fixed sanity bound,
-- because a CHECK cannot honestly reference "now".
ALTER TABLE users ADD COLUMN IF NOT EXISTS birth_year INTEGER
  CHECK (birth_year IS NULL OR (birth_year >= 1900 AND birth_year <= 2100));
ALTER TABLE users ADD COLUMN IF NOT EXISTS gender TEXT
  CHECK (gender IS NULL OR gender IN ('woman','man','other','prefer_not'));
ALTER TABLE users ADD COLUMN IF NOT EXISTS country TEXT
  CHECK (country IS NULL OR char_length(country) BETWEEN 1 AND 60);
