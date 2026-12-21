-- Chaosgram: admin panel (2026-12-21)
-- Idempotent-safe: safe to re-run by hand, though the boot migrator
-- (src/db.js) records each filename in schema_migrations and runs it once.

-- Admin / disabled flags on the account itself. Nobody is admin until the
-- owner claims it through POST /api/admin/claim (first claim wins, then
-- only an existing admin can promote anyone). is_disabled blocks login
-- and refresh; the rows and content stay, so re-enabling restores all.
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_admin BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_disabled BOOLEAN NOT NULL DEFAULT false;

-- Moderation hide: a hidden post/reel drops out of feed, reels, explore,
-- search, profile lists and saved (src/api.js), and its direct GET 404s
-- for everyone but the owner. Nothing is deleted, so unhiding restores it.
ALTER TABLE posts ADD COLUMN IF NOT EXISTS is_hidden BOOLEAN NOT NULL DEFAULT false;

-- App-wide settings the admin edits (app name, branding image URLs,
-- registration_open, maintenance). Plain key/value text; src/admin.js
-- owns the known keys, the defaults and the boolean parsing, so a key
-- that was never set simply reads as its default.
CREATE TABLE IF NOT EXISTS app_config (
  key TEXT PRIMARY KEY,
  value TEXT
);

-- Admin announcements ride the existing notifications table: a new
-- 'announcement' type plus the message itself in `text` (NULL for every
-- like/comment/follow/repost row). actor_id is the admin who sent it.
-- Same constraint-widening dance as 002: find whatever CHECK on
-- notifications mentions type, drop it, re-add under the known name.
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS text TEXT;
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
    CHECK (type IN ('like','comment','follow','repost','announcement'));
END $$;
