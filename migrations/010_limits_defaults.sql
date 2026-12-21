-- Chaosgram: v53 admin limits (2026-12-21)
-- Idempotent-safe: safe to re-run by hand, though the boot migrator
-- (src/db.js) records each filename in schema_migrations and runs it once.
--
-- The owner's call: no limitation for now, every limit defaults big and
-- he sets them himself later from the admin panel (defaults/ranges in
-- src/admin.js). A saved row would keep winning over the new default,
-- so the six limit keys are deleted outright and read as the new
-- defaults until he saves his own. story_hours (24 is the design, not a
-- limitation) and insights_min_people (privacy floor of 3) are
-- deliberately NOT touched.
DELETE FROM app_config WHERE key IN
  ('caption_limit','comment_limit','message_limit','bio_limit',
   'explore_limit','upload_max_mb');

-- 001 capped a comment at 2200 chars in the database itself, which is
-- under the new default comment_limit (5000) and would have turned a
-- long comment into a 500. Widen the CHECK to the top of the config
-- range (20000), so the admin limit is the only limit a user can meet.
-- Caption, bio and message body are plain TEXT with no length CHECK,
-- so nothing else needs widening. Same dance as 002/009: 001 declared
-- the CHECK inline and unnamed, so find whatever CHECK on comments
-- mentions char_length, drop it, re-add under a known name. Existing
-- rows are all <= 2200, so the new CHECK always validates; re-running
-- drops and re-adds the same widened constraint.
DO $$
DECLARE c RECORD;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint
    WHERE conrelid = 'comments'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%char_length%'
  LOOP
    EXECUTE format('ALTER TABLE comments DROP CONSTRAINT %I', c.conname);
  END LOOP;
  ALTER TABLE comments ADD CONSTRAINT comments_body_length_check
    CHECK (char_length(body) BETWEEN 1 AND 20000);
END $$;
