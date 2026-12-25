-- "Your dashboard" count exactly as its owner typed it (5.5K, 500.5T, 5,000).
-- NULL = use the older numeric override or the live count. Additive only.
ALTER TABLE users ADD COLUMN IF NOT EXISTS profile_display_dashboard_text TEXT;
