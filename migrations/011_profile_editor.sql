-- Nullable display overrides: NULL keeps live database-derived counts.
ALTER TABLE users ADD COLUMN IF NOT EXISTS profile_display_posts BIGINT CHECK (profile_display_posts IS NULL OR profile_display_posts >= 0);
ALTER TABLE users ADD COLUMN IF NOT EXISTS profile_display_followers BIGINT CHECK (profile_display_followers IS NULL OR profile_display_followers >= 0);
ALTER TABLE users ADD COLUMN IF NOT EXISTS profile_display_following BIGINT CHECK (profile_display_following IS NULL OR profile_display_following >= 0);
ALTER TABLE users ADD COLUMN IF NOT EXISTS profile_display_dashboard_views BIGINT CHECK (profile_display_dashboard_views IS NULL OR profile_display_dashboard_views >= 0);
