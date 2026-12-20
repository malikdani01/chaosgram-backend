-- Chaosgram: reposts + share counts
-- Idempotent-safe: safe to re-run by hand, though the boot migrator
-- (src/db.js) records each filename in schema_migrations and runs it once.

-- Reposts mirror likes/saves: one row per user+post, so reposting twice is
-- a no-op and the count is just count(*). Works for posts and reels (same
-- posts table). Rows vanish with the user or the post.
CREATE TABLE IF NOT EXISTS reposts (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, post_id)
);
-- Counting reposts for a post (the PK leads with user_id, so it can't do this).
CREATE INDEX IF NOT EXISTS idx_reposts_post ON reposts(post_id);
-- A profile's reposts, newest first.
CREATE INDEX IF NOT EXISTS idx_reposts_user_created ON reposts(user_id, created_at DESC);

-- Shares are an anonymous-ish counter, not a relationship: the same person
-- may share a post many times and we keep no per-share history, so a plain
-- column is the simple/safe choice. It rides along in postSelect via p.*.
-- PostgreSQL 11+ adds a NOT NULL column with a constant default without
-- rewriting the table, so this is fast even on a large posts table.
ALTER TABLE posts ADD COLUMN IF NOT EXISTS shares_count INTEGER NOT NULL DEFAULT 0;

-- Allow 'repost' notifications. 001 declared the type CHECK inline and
-- unnamed, so don't assume Postgres's generated name (notifications_type_check):
-- find whatever CHECK constraint on notifications mentions type, drop it, then
-- add the widened one under a known name. Existing rows are all
-- like/comment/follow, so the new CHECK always validates. Re-running this
-- drops and re-adds the same widened constraint.
DO $$
DECLARE c RECORD;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint
    WHERE conrelid = 'notifications'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%type%'
  LOOP
    EXECUTE format('ALTER TABLE notifications DROP CONSTRAINT %I', c.conname);
  END LOOP;
  ALTER TABLE notifications ADD CONSTRAINT notifications_type_check
    CHECK (type IN ('like','comment','follow','repost'));
END $$;
