# YouTube Statistics Setup & Operations Guide — Det 7:e Gunget

This guide explains how to configure the official **YouTube Data API v3** for Det 7:e Gunget's automatic daily statistics synchronization, apply the additive database migration, verify the first run, and monitor quota usage.

---

## 1. Create or Select a Google Cloud Project

1. Sign in to the [Google Cloud Console](https://console.cloud.google.com/).
2. In the top project selector, select an existing project for Det 7:e Gunget or click **New Project** (e.g. `det-7e-gunget-website`).
3. Confirm the new/selected project is active in the top bar.

---

## 2. Enable YouTube Data API v3

1. Navigate to **APIs & Services → Library** in the left menu.
2. Search for **YouTube Data API v3**.
3. Open the entry and click **Enable**.

---

## 3. Create an API Key

1. Navigate to **APIs & Services → Credentials**.
2. Click **+ Create Credentials → API key**.
3. Copy the generated key to a secure password manager (never commit it to Git or paste it into chat).

---

## 4. Restrict the Key (Vercel-Compatible Server-Side Restrictions)

1. In **APIs & Services → Credentials**, click the newly created API key to edit its settings.
2. Give it a clear name, e.g. `det7egunget-youtube-stats-server`.
3. Under **API restrictions**:
   - Select **Restrict key**.
   - Select **YouTube Data API v3** only.
4. Under **Application restrictions**:
   - Leave set to **None** when deploying on standard **Vercel Hobby/Pro** plans.
   - *Why:* Standard Vercel serverless functions use dynamic outbound IP addresses, so IP restrictions will cause intermittent `403` errors, and HTTP referrer restrictions do not apply to server-to-server requests. Because `YOUTUBE_API_KEY` is strictly server-only (never bundled into client JavaScript, never placed in `runtimeConfig.public`, and never returned by APIs), restricting the key to **YouTube Data API v3** + storing it as an encrypted Vercel Environment Variable is the recommended server-side configuration.
5. Click **Save**.

---

## 5. Add `YOUTUBE_API_KEY` to Vercel Environment Variables

1. Open the Det 7:e Gunget project in the **Vercel Dashboard**.
2. Go to **Settings → Environment Variables**.
3. Add a new variable:
   - **Key:** `YOUTUBE_API_KEY`
   - **Value:** *(paste your restricted YouTube Data API v3 key)*
   - **Environments:** Select **Production** (and **Preview** if desired).
4. Click **Save**.
5. Redeploy (or deploy the release) so the new environment variable takes effect.

> **Fallback behaviour:** If `YOUTUBE_API_KEY` is omitted, the independent YouTube statistics cron job (`/api/cron/sync-youtube-stats`) skips statistics retrieval gracefully (while still purging expired 30-day cached stats) and records a `skipped` run (`API-nyckel saknas`), without affecting the other independent cron jobs.

---

## 6. Production Database Migration Steps

This feature adds **4 nullable columns** to the existing `videos` table via versioned Drizzle migration **`0006_youtube_statistics.sql`**:

- `youtube_view_count` (`INTEGER`, nullable)
- `youtube_like_count` (`INTEGER`, nullable)
- `youtube_comment_count` (`INTEGER`, nullable)
- `youtube_stats_synced_at` (`INTEGER`, nullable timestamp_ms)

Channel statistics, sync status, concurrency lock, and manual refresh cooldown are stored in the existing `site_settings` table.

### Before Applying in Production

1. Create and verify a fresh encrypted backup (`/backup`).
2. Confirm the production Turso database target (`TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`).
3. Apply migration `0006_youtube_statistics.sql` to production **before** or together with deploying the updated application:
   - `pnpm db:migrate-remote -- --confirm-remote` (only when explicitly authorized by Janis).
   - Verify with `pnpm db:check-remote`.
4. Existing videos require **no manual initialization** — their statistics start as `NULL` (omitted gracefully on the public site) until the first successful synchronization.

---

## 7. Deployment Prerequisites Checklist

- [ ] Migration `0006_youtube_statistics` applied and verified on production Turso.
- [ ] `YOUTUBE_API_KEY` configured in Vercel Production environment variables (restricted to YouTube Data API v3).
- [ ] Existing `CRON_SECRET` verified in Vercel Production environment variables.
- [ ] `vercel.json` defines the five independent native Vercel Cron jobs (`/api/cron/sync-merch`, `/api/cron/sync-youtube-videos`, `/api/cron/sync-youtube-stats`, `/api/cron/dispatch-reports`, `/api/cron/evaluate-milestones`).

---

## 8. Verify the First Successful Synchronization

1. Sign in to the CMS at `/admin/analytics` using any band administrator account.
2. Scroll to **YouTube-statistik & Kanalöversikt**.
3. Confirm the status does **not** say `API-nyckel saknas`.
4. Click **Uppdatera YouTube-statistik** to run the first authenticated manual synchronization.
5. Verify:
   - Status badge updates to **Uppdaterad** (or **Delvis uppdaterad** if any registered video is private/deleted on YouTube).
   - Official Channel Overview displays **Prenumeranter** (or `Dold` if hidden on YouTube), **Totala kanalvisningar**, **Offentliga videor**, and **Senast uppdaterad**.
   - Registered videos appear with real view/like/comment counts in the table.
6. Visit `/videos` and `/en/videos` to confirm subtle statistics display in Grid cards, Timeline cards, and the video modal, and verify **Mest visade** / **Most viewed** sorting works cleanly.

---

## 9. Expected Daily API Quota Consumption

Google provides a default quota of **10,000 units/day** for YouTube Data API v3.

Our implementation uses strictly minimal, batched requests with partial response `fields`:

| Operation | Endpoint | Quota Cost | Batching |
| :--- | :--- | :--- | :--- |
| Video statistics | `videos.list?part=statistics` | **1 unit / request** | Up to **50 video IDs** per request |
| Channel statistics | `channels.list?part=statistics` | **1 unit / request** | 1 request per sync |

### Estimated Daily Usage (1 automatic cron run/day)

| Registered Videos | `videos.list` Calls | `channels.list` Calls | Daily Units (Cron) | % of 10,000 Daily Quota |
| :--- | :--- | :--- | :--- | :--- |
| 1 – 50 videos | 1 | 1 | **2 units/day** | **0.02%** |
| 51 – 100 videos | 2 | 1 | **3 units/day** | **0.03%** |
| 101 – 250 videos | 3 – 5 | 1 | **4 – 6 units/day** | **0.04% – 0.06%** |

Manual refreshes in CMS Analytics are protected by a **60-second cooldown** and a **concurrency lock**, keeping total daily usage negligible even with occasional manual refreshes.

---

## 10. Monitoring Quota Usage & Failures

- **Google Cloud Console:** Go to **APIs & Services → Enabled APIs & services → YouTube Data API v3 → Quotas & System Limits** to inspect real-time daily unit consumption and set optional budget/quota alerts.
- **CMS Analytics (`/admin/analytics`):** Inspect the **YouTube-statistik & Kanalöversikt** status badge, last attempted/successful timestamps, and updated/unavailable/failed counts.
- **Vercel Logs:** Check `/api/cron/sync-youtube-stats` execution logs daily (proposed `06:00 UTC`, pending final cutover approval; during Stage 1 cutover, `/api/cron/daily-sync` delegates through the same shared runner). API keys and raw credential URLs are automatically redacted from logs and error messages.

---

## 11. Known Limitations & Policy Behaviour

- **Refresh frequency:** Automatic updates run once daily via `/api/cron/sync-youtube-stats` (proposed `06:00 UTC`, pending final cutover approval). Displayed numbers may differ temporarily from real-time values on YouTube.
- **Hidden or unavailable statistics:** If likes are hidden, comments are disabled, or a video is private/deleted, those values are omitted (or shown as `–` in CMS) and never displayed as fake zeroes. Genuine `0` values are preserved.
- **Subscriber rounding:** YouTube Data API v3 rounds public channel subscriber counts down to 3 significant figures (and omits them entirely if the channel hides its subscriber count).
- **30-day data retention (YouTube API Services Developer Policies):** Cached video and channel statistics are automatically refreshed daily and expire after **30 calendar days** without a successful refresh. Expired statistics are cleared automatically and never served to public or admin views.
- **No historical snapshots or derived metrics:** Only current official YouTube counts are cached; no engagement ratios, estimated earnings, or long-term daily snapshot tables are stored.
