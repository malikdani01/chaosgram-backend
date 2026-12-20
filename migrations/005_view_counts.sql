-- Chaosgram: real, debounced view counts
-- Idempotent-safe: safe to re-run by hand, though the boot migrator
-- (src/db.js) records each filename in schema_migrations and runs it once.
--
-- The counter already exists: 001 created posts.view_count BIGINT NOT NULL
-- DEFAULT 0, and GET /posts/:id used to bump it on every read. So there is
-- deliberately NO second views_count column here -- two counters would only
-- drift apart. The API returns that one column under BOTH names
-- (views_count, the name the frontend reads, and view_count for older code),
-- always the same number. The line below is a no-op on any database that ran
-- 001; it just makes this migration stand on its own.
ALTER TABLE posts ADD COLUMN IF NOT EXISTS view_count BIGINT NOT NULL DEFAULT 0;

-- One row per viewer+post, holding only the LAST counted view. A view counts
-- again only when viewed_at is at least an hour old (see POST /posts/:id/view
-- in src/api.js), so scrolling a reel in and out, looping it, or reopening
-- the app cannot inflate the number -- and the table stays small (it is not
-- a view history, just the debounce state). Rows vanish with the user/post.
CREATE TABLE IF NOT EXISTS post_views (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  viewed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, post_id)
);
-- Deleting a post cascades by post_id (the PK leads with user_id).
CREATE INDEX IF NOT EXISTS idx_post_views_post ON post_views(post_id);
