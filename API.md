# Chaosgram API contract

Base URL: `https://<api>.onrender.com/api` (front-end sets this as `API_BASE` in one config file).
Auth: `Authorization: Bearer <access_token>`. Access token 1h; refresh token 30 days, rotated on use.
Errors: `{ "error": "message" }` with proper HTTP status. Lists accept `?limit=&offset=` where noted in code.

## Auth (Chaosgram's own accounts)
| Method | Path | Auth | Body / notes |
|---|---|---|---|
| POST | `/auth/register` | – | `{username,email,password,display_name?,bio?}` → 201 `{user,access_token,refresh_token}` |
| POST | `/auth/login` | – | `{username|email,password}` → tokens |
| POST | `/auth/refresh` | – | `{refresh_token}` → new tokens (old refresh revoked) |
| POST | `/auth/logout` | ✓ | `{refresh_token?}` |
| GET | `/auth/me` | ✓ | `{user}` incl. counts + email |
| POST | `/auth/change-password` | ✓ | `{current_password,new_password}` (revokes all refresh tokens) |

## Users & follows
| GET | `/users/search?q=` | optional | `{users}` |
| GET | `/users/:username` | optional | `{user}` with posts/followers/following counts, `is_following` |
| PATCH | `/users/me/profile` | ✓ | multipart or JSON: `display_name,bio`, file `avatar` |
| POST/DELETE | `/users/:username/follow` | ✓ | follow / unfollow |
| GET | `/users/:username/followers` · `/following` | optional | `{users}` |

## Posts, reels, explore
Post object: `id,kind(post|reel),media_url,media_type,media_width,media_height,caption,audio_label,views_count,view_count,created_at,username,display_name,avatar_url,likes_count,comments_count,saves_count,reposts_count,shares_count,liked_by_me,saved_by_me,reposted_by_me,is_following,author_verified` (every `*_by_me` is `false` when anonymous; counts are numbers)

**View counts:** one real counter — `posts.view_count` from migration 001 (migration 005 adds only the `post_views` debounce table, deliberately no second counter column) — returned under **both** names on every post/reel object (feed, reels, explore, search, profile posts/reels, saved, reposts, single, create): `views_count` (read this one) and `view_count`, always the same number, never null. It moves **only** through `POST /posts/:id/view` below: call it when a video/reel actually starts playing on screen. Videos only (reels and video posts; an image is a quiet `counted:false` no-op, so fire-and-forget is safe), login required, and debounced per viewer+post — the same person counts at most **once an hour** per video, so scrolling in and out, looping, or reopening the app cannot inflate it (owner included, same rule). `GET /posts/:id` no longer increments anything. Note: counts start from whatever the old GET had already accumulated before 005; nothing is seeded or faked.

**Verified tick:** `users.is_verified` (migration 004, default `false`, set only in the database — no endpoint can set it, so nobody can verify themselves). User objects carry `is_verified`; post/reel objects carry `author_verified`; comments, stories and conversations carry `is_verified`, notifications `actor_verified`. Always a real boolean.

**Media dimensions:** `media_width`/`media_height` are the media's natural *display* pixel size (numbers, or both `null` when unknown — never 0), present on every post/reel object (feed, reels, explore, search, profile, saved, reposts, single) and on stories, so the front-end can reserve `aspect-ratio: media_width / media_height` before the media loads and avoid layout jump; `null` means fall back to measuring on load / a default box (this includes everything uploaded before migration 003 — there is no backfill). The server measures uploads itself: Cloudinary's width/height in production (images and videos), otherwise the file header (PNG/JPEG/GIF/WebP, with JPEG EXIF orientation applied, so an upright phone photo reports upright dimensions). Only when the server cannot measure a file (e.g. local-driver video, HEIC) does it use optional client-sent `media_width`/`media_height` form fields — send the browser's `naturalWidth`/`naturalHeight` or `videoWidth`/`videoHeight` with every upload; they must be a whole-number pair within 1..20000, anything else is ignored (the upload still succeeds, dimensions stay `null`).

| POST | `/posts` | ✓ | multipart: file `media`, `caption`, `kind?`, `audio_label?`, `media_width?`, `media_height?` (see dimensions above) |
| POST | `/reels` | ✓ | same, kind=reel (video recommended) |
| GET | `/feed` | ✓ | own + followed posts; `fallback:true` = latest posts when feed empty |
| GET | `/reels` | optional | reels feed |
| GET | `/explore` | optional | all media, newest first |
| GET | `/search?q=` | optional | `{users,posts}` |
| GET | `/users/:username/posts?kind=` · `/users/:username/reels` | optional | profile grids |
| GET | `/posts/:id` | optional | one post (does **not** count a view — see view counts above) |
| DELETE | `/posts/:id` | ✓ | own only |
| POST/DELETE | `/posts/:id/like` | ✓ | `{liked_by_me,likes_count}` (works for reels too) |
| POST/DELETE | `/posts/:id/save` | ✓ | |
| GET | `/me/saved` | ✓ | |
| POST | `/posts/:id/repost` | ✓ | `{ok:true,reposted_by_me:true,reposts_count}`; idempotent (repeat neither double-counts nor re-notifies), 404 unknown post, notifies owner (`repost`), own post allowed with no self-notification; reels too |
| DELETE | `/posts/:id/repost` | ✓ | `{ok:true,reposted_by_me:false,reposts_count}`; idempotent |
| POST | `/posts/:id/share` | ✓ | `{ok:true,shares_count}`; a plain counter — every call increments (call it when the user actually shares), 404 unknown post |
| POST | `/posts/:id/view` | ✓ | no body → `{ok:true,counted,views_count,view_count}`; videos/reels only (image = `counted:false`, still 200), same viewer counts at most once per hour per video, 404 unknown post, 401 without login |
| GET | `/users/:username/reposts` | optional | `{posts,reposts}` (same list under both keys), posts+reels that user reposted, newest repost first, `?limit=&offset=`, 404 unknown user; `reposted_by_me` is about the viewer, not the profile |
| GET/POST | `/posts/:id/comments` | opt/✓ | POST `{body}` |
| DELETE | `/comments/:id` | ✓ | own only |

## Stories
| POST | `/stories` | ✓ | multipart `media`, `media_width?`, `media_height?`; expires in 24h; story object carries `media_width`/`media_height` (numbers or `null`, as above) |
| GET | `/stories` | ✓ | active stories from own + followed, incl. `media_width`/`media_height` |
| DELETE | `/stories/:id` | ✓ | |

## Inbox (REST polling v1 — poll `?since=<ISO>` every few seconds; WebSocket later)
| GET | `/conversations` | ✓ | other user, last message, `unread_count` |
| POST | `/conversations` | ✓ | `{username}` → existing or new conversation |
| GET | `/conversations/:id/messages?since=` | ✓ | marks read |
| POST | `/conversations/:id/messages` | ✓ | `{body}` |
| POST | `/conversations/:id/read` | ✓ | |

## Notifications / health
| GET | `/notifications` | ✓ | like/comment/follow/repost + `unread_count` |
| POST | `/notifications/read` | ✓ | mark all read |
| GET | `/health` | – | `{ok:true,...}` (checks DB) |

## Example
```js
const r = await fetch(`${API_BASE}/auth/login`,{method:'POST',headers:{'Content-Type':'application/json'},
  body:JSON.stringify({username:'chaoson_replay',password})});
const {access_token,refresh_token,user} = await r.json();
const form=new FormData(); form.append('media',file); form.append('caption','Daily chaos');
await fetch(`${API_BASE}/reels`,{method:'POST',headers:{Authorization:`Bearer ${access_token}`},body:form});
```

## Front-end integration plan (next phase, PWA not edited here)
1. One `API_BASE` config in the PWA (local `http://localhost:4000/api`, production Render URL).
2. Store access+refresh tokens in localStorage; on 401, call `/auth/refresh` once and retry; on failure show Chaosgram login screen.
3. Replace seed/localStorage/IndexedDB data layer (`store.js`/`data.js`) with API calls above — keep IndexedDB only as an offline cache if desired. Uploads go as multipart to `/posts` or `/reels` instead of IndexedDB blobs.
4. Likes/saves/follows/comments/messages/profile edits become API calls with optimistic UI.
5. Relative `/uploads/...` URLs (dev only) must be prefixed with the API origin; Cloudinary URLs are absolute.
