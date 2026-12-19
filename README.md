# Chaosgram Backend

Chaosgram's own back-end: accounts, profiles, follows, posts, reels, stories,
likes, comments, saves, inbox/messages, notifications, search/explore, database
migrations and backups. Front-end (Android PWA) is a separate project.

## Stack and why
- **Node.js + Express** — simple, fast to deploy on Render, same language as the front-end.
- **PostgreSQL (`pg`)** — real relational database with foreign keys/indexes; **Neon free** in production (no time limit, no card, 1GB/project) — see the Render Postgres warning below.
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

## Deploy
**Full step-by-step: [`DEPLOY.md`](DEPLOY.md)** — two GitHub repos, Neon, Cloudinary,
Render API + static site, wiring the URLs together, demo seed, first backup,
troubleshooting. In short:

1. **GitHub** — two repos: `chaosgram-app` (front-end PWA) and `chaosgram-backend` (this API).
2. **Neon** (free PostgreSQL) — create a project, then Neon console → your project →
   **Connect** → copy the **pooled** connection string exactly (including
   `?sslmode=require&channel_binding=require`) as `DATABASE_URL`, and the **direct**
   (non-pooled) one as `DATABASE_URL_DIRECT` for backups.
3. **Cloudinary** (free) — photos/videos live here permanently.
4. **Render** — New → Blueprint → this repo (`render.yaml` creates the API web service
   only, no database); paste the secrets into Render env vars yourself. Then the
   front-end static site from its repo, point its `js/config.js` `API_BASE` at the API,
   set `CORS_ORIGINS`/`FRONTEND_URL` on the API to the real static-site URL, redeploy both.

Ammar creates every account himself; secrets live only in Render env vars — never in
chat, code or git.

### Free-tier warnings (check current limits — they change)
- ⚠️ **Render FREE Postgres expires after 30 days, and the data is deleted after a
  14-day grace period.** That is why production uses Neon. Render Postgres is only a
  commented-out alternative in `render.yaml`.
- Render free web service **sleeps after ~15 minutes idle** → the first load after that
  can take **~1 minute**. This is normal, not a bug. The static front-end does not sleep.
- **Neon free: 1GB per project**, no time limit, no card. 1GB is a lot of text data
  (media is in Cloudinary, not the database); check current compute/usage limits.
- **Cloudinary free** has storage, bandwidth and per-file (especially video) limits —
  check the current limits in your Cloudinary dashboard; `MAX_UPLOAD_MB` is only the
  API's own cap and Cloudinary may reject smaller files. Fine for personal use.
- Render **cron jobs may be paid**; backups can be run manually for free (below).

## Backups
```bash
export DATABASE_URL_DIRECT='postgresql://...direct neon string...?sslmode=require&channel_binding=require'
npm run backup    # pg_dump custom format, 7 daily + 4 weekly retention
bash scripts/restore.sh backups/daily/chaosgram_....dump
```
- Backups use Neon's **direct** (non-pooled) string: `DATABASE_URL_DIRECT` is preferred
  when set (`DATABASE_URL` is only a fallback, and a `-pooler` host triggers a warning).
  The SSL params pass straight through to `pg_dump`; single-quote the string in a shell
  or the `&` breaks the command. `pg_dump` must be **>= the Neon server version**.
- Set `BACKUP_S3_BUCKET` (+ AWS keys, optional endpoint) to copy each backup to **private** S3-compatible storage.
- **Never** put backups in a public GitHub repo/release — they contain private data (emails, messages, password hashes).
- Scheduled: uncomment the cron service in `render.yaml` (uses `Dockerfile.backup` with `pg_dump`), or run the script from any scheduler.
- Media files live in Cloudinary; the DB dump stores their URLs/keys. Enable Cloudinary backup/versioning if available, or sync media separately for full disaster recovery.
- Test a restore before trusting a backup — into a **throwaway** Neon project/database,
  never by restoring over production.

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
