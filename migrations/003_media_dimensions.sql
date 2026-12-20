-- Chaosgram: natural media dimensions for posts/reels and stories
-- Idempotent-safe: safe to re-run by hand, though the boot migrator
-- (src/db.js) records each filename in schema_migrations and runs it once.
--
-- Nullable on purpose: rows that predate this migration have unknown
-- dimensions (no backfill here), and some uploads cannot be measured
-- server-side (e.g. a local-driver video whose client sent no size).
-- NULL means "unknown — frontend, measure on load / use your default box",
-- never 0, so the frontend can tell unknown apart from a real size.
-- When present, both are the *display* pixel size (EXIF orientation already
-- applied for JPEGs we parse ourselves), so media_width/media_height is the
-- aspect ratio to reserve before the media loads — no layout jump.
-- The API only ever writes the pair together or neither.
ALTER TABLE posts   ADD COLUMN IF NOT EXISTS media_width  INTEGER;
ALTER TABLE posts   ADD COLUMN IF NOT EXISTS media_height INTEGER;
ALTER TABLE stories ADD COLUMN IF NOT EXISTS media_width  INTEGER;
ALTER TABLE stories ADD COLUMN IF NOT EXISTS media_height INTEGER;

-- Positive when present. Postgres has no ADD CONSTRAINT IF NOT EXISTS, so
-- guard each one by name in pg_constraint to keep this re-runnable.
-- Existing rows are all NULL here, so the CHECKs always validate.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
    WHERE conname = 'posts_media_width_positive' AND conrelid = 'posts'::regclass) THEN
    ALTER TABLE posts ADD CONSTRAINT posts_media_width_positive
      CHECK (media_width IS NULL OR media_width > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
    WHERE conname = 'posts_media_height_positive' AND conrelid = 'posts'::regclass) THEN
    ALTER TABLE posts ADD CONSTRAINT posts_media_height_positive
      CHECK (media_height IS NULL OR media_height > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
    WHERE conname = 'stories_media_width_positive' AND conrelid = 'stories'::regclass) THEN
    ALTER TABLE stories ADD CONSTRAINT stories_media_width_positive
      CHECK (media_width IS NULL OR media_width > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
    WHERE conname = 'stories_media_height_positive' AND conrelid = 'stories'::regclass) THEN
    ALTER TABLE stories ADD CONSTRAINT stories_media_height_positive
      CHECK (media_height IS NULL OR media_height > 0);
  END IF;
END $$;
