# Chaosgram Backend

Chaosgram's own back-end: accounts, profiles, follows, posts, reels, stories,
likes, comments, saves, inbox/messages, notifications, search/explore, database
migrations and backups. Front-end (Android PWA) is a separate project.

## Stack and why
- **Node.js + Express** — simple, fast to deploy on Render, same language as the front-end.
- **PostgreSQL (`pg`)** — real relational database with foreign keys/indexes; Render, Neon or Supabase all provide it.
- **JWT + bcrypt** — access token 1h, rotating refresh token 30 days (hashed in DB), passwords bcrypt-hashed (cost 12).
- **Media storage layer** — local disk for development, **Cloudinary** for production, because Render's free disk is ephemeral (uploads would vanish on restart/redeploy). S3-compatible storage can be added behind `src/storage.js`.
- Plain JavaScript, minimal dependencies, no build step.

## Run locally
```bash
npm install
cp .env.example .env        # set DATABASE_URL, or for a quick local try:
USE_PGLITE=1 npm start      # real PostgreSQL via WASM (PGlite), dev/test only
npm test                    # full API test suite against PGlite
npm run seed                # OPTIONAL invented demo users/posts
```
Migrations run automatically on boot (`migrations/*.sql`, tracked in `schema_migrations`).
Ammar's own account is **not** seeded — he registers it himself in the app.

## Deploy (GitHub → Render)
Accounts needed (all free to start; never send passwords in chat — log in yourself / secure entry):
1. **GitHub** — push this repo (and the front-end repo).
2. **Render** — New → Blueprint → pick this repo (`render.yaml` creates API + Postgres). Set `CORS_ORIGINS`/`FRONTEND_URL` to the front-end URL.
3. **Cloudinary** (free) — photos/videos live here permanently. Copy cloud name/API key/secret into Render env vars.
4. Deploy front-end static site, point its `API_BASE` at the API URL, redeploy.

### Free-tier warnings (check current limits — they change)
- Render free web service **sleeps when idle** → first request after a while is slow.
- Render free Postgres has **size and expiry limits** — check current terms; Neon/Supabase free Postgres are good alternatives (just change `DATABASE_URL`).
- Render cron jobs may be **paid**; backups can also be run manually or from any machine with `pg_dump`.
- Cloudinary free tier has storage/bandwidth/video-size limits — fine for personal use, not for a big public app.

## Backups
```bash
DATABASE_URL=... npm run backup    # pg_dump custom format, 7 daily + 4 weekly retention
DATABASE_URL=... bash scripts/restore.sh backups/daily/chaosgram_....dump
```
- Set `BACKUP_S3_BUCKET` (+ AWS keys, optional endpoint) to copy each backup to **private** S3-compatible storage.
- **Never** put backups in a public GitHub repo/release — they contain private data (emails, messages, password hashes).
- Scheduled: uncomment the cron service in `render.yaml` (uses `Dockerfile.backup` with `pg_dump`), or run the script from any scheduler.
- Media files live in Cloudinary; the DB dump stores their URLs/keys. Enable Cloudinary backup/versioning if available, or sync media separately for full disaster recovery.
- Test a restore before trusting a backup.

## Security basics included
Helmet headers, CORS allow-list via env, auth rate limiting, input validation,
upload type/size limits, hashed passwords & refresh tokens, JWT expiry,
ownership checks on deletes, error handler that doesn't leak internals in
production, request logging without bodies/tokens/secrets.

## Known limitations / later upgrades
- Messages are REST polling v1 (a few seconds delay); WebSocket real-time later.
- No email verification/password-reset email yet (needs an email service).
- No video transcoding/thumbnails (Cloudinary can add this), no push notifications yet.
- Feed is chronological (own + followed), no ranking algorithm.
- Privacy settings (private account, blocking, reporting) not in v1 — add before public launch.

API contract: see `API.md`.
