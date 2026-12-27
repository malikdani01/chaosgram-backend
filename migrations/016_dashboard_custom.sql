-- Chaosgram: "Your dashboard" editor (2026-12-27). The owner's own typed
-- values, one row per user and period (7/30/90 days), kept APART from the
-- tracked numbers, which are never changed. Additive only.
CREATE TABLE IF NOT EXISTS dashboard_custom (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  days INT NOT NULL CHECK (days IN (7,30,90)),
  data JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, days)
);
