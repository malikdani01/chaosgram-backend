-- Chaosgram: daily Home / Reels / Search feed (2026-12-29). Additive only.
-- Feed accounts are public Instagram accounts the daily job brings posts from:
-- they own rows in posts like anyone else, but nobody can log in to them.
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_feed_account BOOLEAN NOT NULL DEFAULT FALSE;
-- Day label (YYYY-MM-DD) of the batch a daily post belongs to.
ALTER TABLE posts ADD COLUMN IF NOT EXISTS daily_batch TEXT;
CREATE INDEX IF NOT EXISTS idx_posts_daily_batch ON posts(daily_batch) WHERE daily_batch IS NOT NULL;
-- What was already shown, so a post does not come back on a later day.
CREATE TABLE IF NOT EXISTS daily_feed_seen (
  source_id TEXT PRIMARY KEY,
  day TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS daily_feed_accounts (
  username TEXT PRIMARY KEY,
  last_used TEXT,
  misses INT NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS daily_feed_state (
  id INT PRIMARY KEY CHECK (id=1),
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  live_batch TEXT,
  status TEXT NOT NULL DEFAULT 'idle',
  stage TEXT NOT NULL DEFAULT '',
  error TEXT,
  attempt_day TEXT,
  attempts INT NOT NULL DEFAULT 0,
  posts_count INT NOT NULL DEFAULT 0,
  reels_count INT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ
);
INSERT INTO daily_feed_state(id) VALUES(1) ON CONFLICT DO NOTHING;
-- Copy of the demo posts the job removes, so they can be put back.
CREATE TABLE IF NOT EXISTS removed_demo_posts (
  id TEXT PRIMARY KEY,
  data JSONB NOT NULL,
  removed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Starting pool: public European accounts (clubs, cities, museums, makers).
INSERT INTO daily_feed_accounts(username) VALUES
 ('fcbarcelona'),('realmadrid'),('atleticodemadrid'),('fcbayern'),('bvb09'),('juventus'),('acmilan'),('inter'),('psg'),
 ('arsenal'),('liverpoolfc'),('chelseafc'),('mancity'),('manchesterunited'),('spursofficial'),('afcajax'),('slbenfica'),('fcporto'),
 ('championsleague'),('premierleague'),('laliga'),('bundesliga'),('seriea'),
 ('scuderiaferrari'),('mercedesamgf1'),('redbullracing'),('mclaren'),('rolandgarros'),('wimbledon'),('letourdefrance'),
 ('ferrari'),('lamborghini'),('porsche'),('bmw'),('mercedesbenz'),('audi'),('astonmartin'),('bugatti'),('volvocars'),('redbull'),
 ('visitnorway'),('visitsweden'),('visitdenmark'),('visitcopenhagen'),('visitportugal'),('visitscotland'),('visitlondon'),
 ('tourismireland'),('myswitzerland'),('visitaustria'),('ourfinland'),('visitestonia'),('croatiafulloflife'),('visit_berlin'),('parisjetaime'),
 ('museelouvre'),('rijksmuseum'),('vangoghmuseum'),('britishmuseum'),('museodelprado'),('uffizigalleries'),('tate'),
 ('europeanspaceagency'),('bbcearth'),('eurovision'),('jamieoliver'),('gordongram'),('khaby00'),('lego'),('adidas')
ON CONFLICT DO NOTHING;
