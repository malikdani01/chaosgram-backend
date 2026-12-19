# Chaosgram — Deployment Guide (start to finish)

This is the one canonical guide for putting Chaosgram online, for free.
Follow the steps **in order** — the order matters, because each service needs a
URL or a key from the one before it.

```
GitHub (2 repos)  ->  Neon (database)  ->  Cloudinary (photos/videos)
   ->  Render API (chaosgram-backend)  ->  Render static site (chaosgram-app)
   ->  connect the two URLs  ->  demo seed  ->  register your account  ->  first backup
```

**You create every account yourself.** Never paste a password, database URL,
API secret or token into chat, code, or GitHub. Secrets go in exactly one place:
**Render environment variables** (plus your own password manager).

---

## What it costs: nothing, with honest limits

| Piece | Service | Cost | Limits to know about |
|---|---|---|---|
| Code | GitHub | Free (private repos included) | — |
| Front-end PWA | Render static site | Free | Does not sleep. Check current bandwidth limits. |
| API | Render web service | Free | **Sleeps after ~15 minutes idle. The first load after that can take ~1 minute**, then it is fast again. Normal, not a bug. |
| Database | **Neon** PostgreSQL | Free, **no card, no time limit** | **1GB per project** — a lot, since photos/videos are *not* in the database, only text and links. Check current compute/usage limits in the Neon console. |
| Photos/videos | Cloudinary | Free tier | Storage, bandwidth and per-file limits, especially video size. **Check the current limits** in your Cloudinary dashboard — they change, and they may be lower than the API's own `MAX_UPLOAD_MB`. Fine for personal use, not a big public app. |
| Backups | Manual `npm run backup` | Free | Render **cron jobs may be paid** — check pricing before enabling the scheduled one. |

> ⚠️ **Why not Render's own free database?** Render FREE Postgres **expires
> after 30 days, and after a 14-day grace period the data is deleted.** Your
> accounts, posts and messages would simply vanish. That is the whole reason
> the database is Neon. (Render Postgres is still in `render.yaml`, commented
> out, with this warning, in case you ever pay for a Render database.)
>
> Card: Neon free needs no card. If any service ever asks you for a card for a
> free tier, stop and re-check which plan you selected — you should not need
> to add one for this setup, and you should never be surprised by a charge.

Free tiers change. Where this guide says "check current limits", believe the
service's own dashboard over this file.

---

## 0. Two GitHub repos (keep them separate)

**Decision: keep two repos** — `chaosgram-app` (front-end PWA) and
`chaosgram-backend` (this API). Why:

- Each already has its own `render.yaml` at its root, so Render can deploy each
  one directly, with no folder juggling.
- Independent deploys: fixing a button in the app does not restart the API,
  and an API change does not redeploy the app.
- No restructure, no merged history to untangle, nothing lost.
- The front-end is plain static files and the API is Node — they are genuinely
  different things that happen to talk over HTTPS.

The only "cost" is one line of configuration: the app must know the API's URL
(step 5). That is a fair trade.

### Create and push them

On GitHub, create **two new repositories**, named `chaosgram-app` and
`chaosgram-backend`:

- **Private** is recommended (Render can still deploy them once you connect
  GitHub). There are no secrets in the code either way, but private is calmer.
- Create them **completely empty**: no README, no `.gitignore`, no licence.
  An auto-created README makes the first push fail.

Then, in each folder on your computer (replace `YOUR_USERNAME`):

```bash
# --- API ---
cd chaosgram-backend
git remote add origin https://github.com/YOUR_USERNAME/chaosgram-backend.git
git branch -M main
git push -u origin main

# --- Front-end ---
cd ../chaosgram-app
git remote add origin https://github.com/YOUR_USERNAME/chaosgram-app.git
git branch -M main
git push -u origin main
```

If git says `remote origin already exists`, use
`git remote set-url origin https://github.com/YOUR_USERNAME/<repo>.git` instead.
Before pushing, a quick `git status` should show **no `.env` file** — it is
git-ignored, and it must stay that way.

---

## 1. Neon — the database (do this first)

1. Create a Neon account and a new project, e.g. `chaosgram`. Pick a region
   close to where Render will run the API / close to you. The default database
   name (`neondb`) is fine. You do **not** need to create any tables — the API
   creates them itself on first boot.
2. In the Neon console, open your project and click **Connect**.
3. Copy **two** connection strings into your password manager:
   - **Pooled** connection string (pooled connection ON; the host contains
     `-pooler`). This is `DATABASE_URL`, the one the API uses.
   - **Direct** connection string (pooled connection OFF; no `-pooler` in the
     host). This is `DATABASE_URL_DIRECT`, used only for backups/restores.
4. Copy them **exactly**, including the end:
   `?sslmode=require&channel_binding=require`. Do not trim, retype or "tidy"
   them. The code is built for exactly this string.

Why pooled for the API? Neon's pooler lets a small free API share connections
sensibly instead of exhausting the database. Why direct for backups?
`pg_dump`/`pg_restore` want a real, single session, not a pooler.

## 2. Cloudinary — photos and videos

Render's free disk is **ephemeral**: anything saved to it disappears on the
next restart or deploy. So uploads must never live there.

1. Create a Cloudinary account (free tier).
2. From the dashboard's API keys / product environment credentials, note three
   values: **cloud name**, **API key**, **API secret**. The secret is a real
   secret — password manager and Render env vars only.
3. Check your current free limits there (storage, bandwidth, max video size)
   so an upload failure later is not a mystery.

## 3. Render — the API web service

1. Create a Render account and connect your GitHub.
2. **New → Blueprint**, and pick the **`chaosgram-backend`** repo. Render reads
   `render.yaml` at the root and proposes one free web service,
   `chaosgram-api`. There is deliberately **no database** in it.
   - Build command: `npm install --omit=dev`
   - Start command: `npm start` (database migrations run automatically on boot)
   - Health check: `/api/health`
   - Plan: **Free**
3. Render asks for the env vars marked `sync: false`. Fill them in from the
   table in the next section. You do not know the front-end URL yet — if Render
   insists on `CORS_ORIGINS` / `FRONTEND_URL`, put a temporary
   `https://chaosgram.onrender.com`; you will correct both in step 5. The API
   boots fine either way (CORS only affects browsers).
4. Deploy, then open `https://<your-api>.onrender.com/api/health`.
   You want `{"ok":true,...}`. That one response proves Render, the API code,
   the Neon connection, SSL and the migrations all work.
   The first boot can take a while; check Render's **Logs** if it fails.

> **Copy the API URL Render actually gives you.** If `chaosgram-api` was taken,
> Render adds a suffix (e.g. `chaosgram-api-xxxx.onrender.com`). Use the real
> one everywhere below — do not assume the nice name.

Manual fallback (only if the Blueprint route is unavailable): New → Web
Service → `chaosgram-backend`, runtime Node, the build/start commands and
health check above, Free plan, then add every env var from the table yourself,
including generating a long random `JWT_SECRET`.

### Environment variables — exact names

Set on the **Render API service** (chaosgram-api → Environment), unless noted.

| Name | Value / where it comes from | Service |
|---|---|---|
| `NODE_ENV` | `production` (already in `render.yaml`) | API |
| `DATABASE_URL` | Neon console → project → **Connect** → **pooled** string, copied exactly | API |
| `JWT_SECRET` | **Generated by Render** (`generateValue: true`). Do not type your own. Changing it later logs everyone out. | API |
| `CORS_ORIGINS` | The real front-end URL, e.g. `https://chaosgram.onrender.com` — no trailing slash, no path, never `*`. Comma-separate if you ever have two. | API |
| `FRONTEND_URL` | The same front-end URL (demo-seed images point at it) | API (+ seed) |
| `STORAGE_DRIVER` | `cloudinary` (already in `render.yaml`) | API |
| `CLOUDINARY_CLOUD_NAME` | Cloudinary dashboard | API |
| `CLOUDINARY_API_KEY` | Cloudinary dashboard | API |
| `CLOUDINARY_API_SECRET` | Cloudinary dashboard — secret | API |
| `MAX_UPLOAD_MB` | Optional, `100` in `render.yaml`. Only the API's cap; Cloudinary free may reject smaller files. | API |
| `PORT` | **Do not set.** Render sets it automatically. | — |
| `DATABASE_URL_DIRECT` | Neon **direct** (non-pooled) string. Backups/restores only; the API does not need it. | Backup / your terminal |
| `BACKUP_S3_BUCKET` | Optional: a **private** S3-compatible bucket for off-site backups | Backup |
| `BACKUP_S3_ENDPOINT` | Optional: endpoint, if your storage is not AWS S3 | Backup |
| `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` | Optional: keys for that private bucket | Backup |
| `BACKUP_DIR` | Optional: where dumps are written (default `backups`) | Backup |

The front-end static site needs **no secrets and no env vars** — its only
configuration is the public API URL in `js/config.js`. Anything in front-end
code is visible to every visitor, so nothing secret may ever go there.

## 4. Render — the front-end static site

1. **New → Blueprint**, pick the **`chaosgram-app`** repo. Its own `render.yaml`
   at the root describes the static site, so trust it rather than inventing
   settings. (Manual fallback: New → Static Site → `chaosgram-app`, no build
   command needed for plain static files, publish directory = the folder that
   contains `index.html`, normally the repo root `.`.)
2. Deploy, and copy the **real static-site URL** Render shows you, e.g.
   `https://chaosgram.onrender.com` (again, watch for an added suffix).

At this point the app will load, but logins/posts will not work yet: the two
halves do not know each other's real addresses. That is step 5.

## 5. Connect them (the step people forget)

Two small changes, one in each direction:

**A. Tell the app where the API is.** In the `chaosgram-app` repo, open
**`js/config.js`** and set the production `API_BASE` to your real API URL
**with `/api` on the end and no trailing slash**:

```js
https://<your-api>.onrender.com/api
```

It ships with the placeholder `https://chaosgram-api.onrender.com/api` and
auto-detects localhost for development, so if Render really gave you that
exact name, nothing needs changing — but check, do not assume. Then:

```bash
cd chaosgram-app
git add js/config.js
git commit -m "Point the app at the production API"
git push
```

**B. Tell the API where the app is.** In Render → `chaosgram-api` →
Environment, set both of these to the real static-site URL from step 4:

```
CORS_ORIGINS=https://<your-app>.onrender.com
FRONTEND_URL=https://<your-app>.onrender.com
```

Exact origin only: `https://`, the host, nothing after it. Save, and deploy if
Render asks.

**C. Redeploy both** (the push in A and the env change in B usually trigger
this automatically; if not, Manual Deploy → Deploy latest commit on each).
Then open the app, and check `https://<your-api>.onrender.com/api/health`
once more. Remember the API may be asleep: give the first load a minute.

## 6. Demo seed — run it once, so the feed is not empty

**Recommended: run the demo seed once.** It creates a few clearly invented demo
users and posts (`ali.frames`, `studio.north`, …) so the app does not open onto
an empty feed, and so you can see likes, comments and follows working. They are
flagged `is_demo` in the database, their passwords are random and unusable —
nobody can log in as them — and **your own account is never seeded**: you
register it yourself in the app (step 7).

Two things must be true first:

- `FRONTEND_URL` is the **real** static-site URL. Seed image URLs point at the
  front-end's own assets (`<FRONTEND_URL>/assets/...`), so seeding with a wrong
  or placeholder URL gives you broken pictures.
- The API has booted at least once (or the seed will run the migrations itself
  — either way is fine).

**How to run it.** Render's Shell may not be available on the free plan, so the
reliable way is from **your own computer**, talking to Neon over the internet.
You need Node.js installed. In the `chaosgram-backend` folder, create a local
`.env` file with just these two lines (it is git-ignored; never commit it, and
never paste these values into chat):

```
DATABASE_URL=<paste the Neon pooled string here, in your own editor>
FRONTEND_URL=https://<your-app>.onrender.com
```

Then:

```bash
cd chaosgram-backend
npm install
npm run seed
```

You should see `Demo seed done (invented users only).` Running it again is safe
— it will not duplicate the demo users or posts — but note it also will not
*fix* image URLs seeded with a wrong `FRONTEND_URL`. If that happens, delete
the demo data (below) and seed again with the right URL.

(If your Render plan does give you a Shell on the API service, `npm run seed`
there works too, and uses the env vars already set. The local way above works
regardless.)

### Removing the demo data later

When real people are posting and the demo accounts are just clutter, open the
Neon console → your project → **SQL Editor**, look before you delete:

```sql
SELECT username FROM users WHERE is_demo = TRUE;
```

and then:

```sql
DELETE FROM users WHERE is_demo = TRUE;
```

Their posts, likes, comments, saves and follows go with them automatically
(the database is set up to cascade). Real accounts are untouched — only rows
flagged `is_demo` are removed. Take a backup first anyway (step 8); it costs
nothing and makes any mistake boring instead of fatal.

## 7. Your account, and a real end-to-end check

1. Open the app and **register your own account yourself**, with a password
   only you know.
2. Then actually test the things that can be mis-wired:
   - the demo feed loads, with pictures (proves API + Neon + `FRONTEND_URL`);
   - post a photo, then reload (proves Cloudinary — the image should still be
     there, and its URL should be a Cloudinary one);
   - like, comment, save, follow a demo user;
   - log out and back in;
   - upload a short video/reel, keeping Cloudinary's free video limit in mind.
3. Redeploy the API once (Manual Deploy) and confirm your post is **still
   there**. That is the proof that nothing important lives on Render's disk.

## 8. First backup (do it now, while it is still boring)

Backups use Neon's **direct** string and `pg_dump`, which you install once
(the PostgreSQL client tools for your OS). **`pg_dump` must be the same version
as the Neon server or newer**, or it refuses with a version-mismatch error:
compare `pg_dump --version` with the Postgres version shown in the Neon
console, and install a newer client if yours is older.

```bash
cd chaosgram-backend
export DATABASE_URL_DIRECT='postgresql://...your direct Neon string...?sslmode=require&channel_binding=require'
npm run backup
ls backups/daily
```

- The **single quotes matter**: the string contains `&`, and without quotes
  your shell will cut the command in half.
- Type/paste that string only in **your own terminal**, never in chat. (It will
  land in your shell history; clear that line if that bothers you.)
- You should get `backups/daily/chaosgram_<date>_<time>.dump`, a non-trivial
  file size, and no `-pooler` warning. Retention is automatic: 7 daily, 4 weekly.
- **Keep a copy somewhere else** — a backup on the same laptop is half a backup.
  Private cloud storage is good; `BACKUP_S3_BUCKET` automates it. **Never** put
  a dump in a GitHub repo or release, public or "probably fine": it contains
  emails, private messages and password hashes.
- The dump covers the database, including the Cloudinary URLs/keys of every
  photo and video. The media files themselves live in Cloudinary, so for full
  disaster recovery also keep an eye on Cloudinary's own backup/versioning
  options, if your plan has them.
- Scheduled backups: the cron service in `render.yaml` is commented out because
  **Render cron may be paid**. Running `npm run backup` by hand is free — a
  monthly reminder is a perfectly good system at this size, and more often once
  real people depend on it.

**Test a restore before you trust it — but never on production.**
`scripts/restore.sh` overwrites the database you point it at. Create a
throwaway Neon project/database, point `DATABASE_URL_DIRECT` at *that*, restore
into it, and check the users/posts are really there:

```bash
export DATABASE_URL_DIRECT='postgresql://...THROWAWAY database, not production...'
bash scripts/restore.sh backups/daily/chaosgram_<date>_<time>.dump
```

It asks you to type `RESTORE` — that pause is there on purpose. Re-check which
database the URL names before you type it. Then delete the throwaway.

## 9. Install it on your Android phone

Open the static-site URL in **Chrome on Android**, then menu (**⋮**) →
**Install app** (or **Add to Home screen**). Chaosgram is a PWA, so it then
opens full-screen from its own icon like a normal app — no Play Store, no APK.
Share that same URL with anyone you want to invite; they install it the same way.

## 10. How updates work from now on

- **Push to `main`, and Render deploys.** App repo → static site redeploys;
  backend repo → API redeploys. They are independent, so a front-end tweak
  never restarts the API. (If a deploy does not start, check that auto-deploy
  is on for that service, or use Manual Deploy.)
- **Database changes**: add a new numbered file in `migrations/`; the API
  applies pending migrations automatically on boot and records them, so each
  runs exactly once. Never edit a migration that has already run in production.
- **The PWA is network-first**, so users get the new version on the next load
  with a connection rather than being stuck on an old cached copy. If a phone
  still looks stale, fully close and reopen the app.
- **Secrets**: rotate them in Render env vars, not in code. If a Neon or
  Cloudinary secret ever leaks, reset it in that service's console first, then
  update Render. Changing `JWT_SECRET` is safe but logs everyone out.
- Before any risky change, take a backup (step 8). It is one command.

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| First load takes ~1 minute, then everything is fast | Render free API slept after ~15 min idle | Nothing is broken. Wait for it. Only a paid instance removes this. |
| Browser console: CORS error / "blocked by CORS policy", app loads but no data | `CORS_ORIGINS` is not the exact front-end origin, or the API has not redeployed since you changed it | Set `CORS_ORIGINS=https://<your-app>.onrender.com` (no slash, no path, not `*` — `*` is deliberately ignored), save, redeploy the API. In production, *only* listed origins are allowed; localhost is allowed automatically in development only. |
| App loads, every request 404s | `API_BASE` missing `/api`, or pointing at the placeholder/wrong service name | `js/config.js` production `API_BASE` = `https://<your-api>.onrender.com/api`, no trailing slash. Check `<that URL>/health` in a browser. |
| `401` / "Login required" / logged out unexpectedly | Access token expired and refresh failed, `JWT_SECRET` changed, or the account's refresh tokens were revoked (e.g. password change) | Log in again. If *everyone* was logged out at once, `JWT_SECRET` changed — do not change it casually. If login itself 401s, it is the username/password; there is no password-reset email yet, so keep your password in a password manager. |
| Upload fails, everything else works | Cloudinary keys wrong/missing, `STORAGE_DRIVER` not `cloudinary`, or the file is over a limit (API `MAX_UPLOAD_MB`, or Cloudinary's free image/video limit, which may be lower) | Check the three `CLOUDINARY_*` vars and `STORAGE_DRIVER` in Render, read the API log for Cloudinary's own error message, and try a smaller file. Check current Cloudinary free limits. |
| Photos vanish after a deploy | Uploads were stored on Render's ephemeral disk (`STORAGE_DRIVER=local` in production) | Set `STORAGE_DRIVER=cloudinary` and redeploy. Files already lost that way are gone; new uploads will be permanent. |
| API will not boot: SSL / certificate / `DATABASE_URL` errors in Render logs | The Neon string was trimmed or edited (missing `?sslmode=require...`), a space/newline crept in when pasting, or the pooled/direct strings got mixed up | Re-copy the **pooled** string from Neon → Connect, exactly, into Render's `DATABASE_URL`. Do not add `PGSSLMODE=disable`. The code lets the string's own `sslmode` decide, so an exact copy just works. |
| "too many connections" from the database | The API is using the direct string, or many instances | The API must use the **pooled** (`-pooler`) string. Direct is for backups only. |
| Demo posts show broken images | Seeded before `FRONTEND_URL` was the real static-site URL | Delete the demo users (`DELETE FROM users WHERE is_demo = TRUE;`), set the correct `FRONTEND_URL`, run `npm run seed` once more. |
| `pg_dump`: server version mismatch | Your `pg_dump` is older than Neon's Postgres | Install a newer PostgreSQL client (>= the server version in the Neon console). |
| Backup warns about a POOLED string | `DATABASE_URL_DIRECT` is unset, or set to the pooled string | Use the direct string (Neon → Connect → pooled OFF, no `-pooler` in the host). |
| Shell command with the database URL does something strange | The unquoted `&` in `&channel_binding=require` split the command | Always single-quote the whole URL: `export DATABASE_URL_DIRECT='postgresql://...'` |
| Render build fails | Usually a wrong repo, or settings typed by hand instead of the Blueprint | Deploy via **New → Blueprint** so `render.yaml` is used: build `npm install --omit=dev`, start `npm start`, health `/api/health`, Node >= 20. Read the first real error in the build log, not the last line. |
| `/api/health` fails but the service is "live" | The API is up but cannot reach Neon | It checks the database on purpose. Check `DATABASE_URL`, then the Neon console (project paused/over a free limit?). |

## The short version, for later

Neon pooled string → `DATABASE_URL`. Cloudinary keys → Render. API on Render
free (it sleeps; that is expected). App as a Render static site. `API_BASE` in
`js/config.js` points at the API, `CORS_ORIGINS`/`FRONTEND_URL` point back at
the app. Seed once, register yourself, back up with the direct string, and
push to `main` to update. No card, no 30-day database expiry, no secrets
anywhere except Render env vars and your password manager.
