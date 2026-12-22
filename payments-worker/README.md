# MINIAPPVKMUZ Worker

Cloudflare Worker backend for the existing Telegram Stars subscriptions and new music catalog/bot workflow. D1 stores metadata only; audio remains in Telegram. Do not configure R2.

## Existing production resources

- Worker: `vkmuzpremium-stars-payments`
- D1: `vkmuzpremium_stars` (retain the database ID already present in `wrangler.toml`)
- Known production Worker URL: `https://vkmuzpremium-stars-payments.shamsiddinov07xz.workers.dev`
- Existing read-only diagnostics currently return `configured: true`, `database: true`, bot `VkMuzicXbot`, and `webhookMatches: false`.

## Database migration

The migration set begins with an idempotent copy of the existing payment schema (`0001_existing_stars.sql`) and adds music tables/indexes (`0002_music_platform.sql`). Apply to the correct existing D1 only after confirming the Cloudflare account and database:

```sh
npx wrangler d1 migrations apply vkmuzpremium_stars --remote
```

Do not create another D1 or edit the checked-in ID. Review the dry-run/local tests first. `schema.sql` is retained as a combined manual-init script; versioned migrations are the preferred path for an existing database.

## Worker secrets and variables

Keep these as Worker Secrets, not regular vars or GitHub files:

- `BOT_TOKEN` — existing Telegram bot token.
- `CHANNEL_ID` — the private channel identifier; bot must be an administrator with post/delete rights.
- `ADMIN_IDS` — comma- or whitespace-separated numeric Telegram IDs allowed to moderate.
- `STREAM_SECRET` — a long random secret for signed short-lived audio URLs, separate from the bot token.

The existing `MINI_APP_URL` variable should ultimately point at the Pages URL. The frontend currently calls the existing Worker host noted above.

## Webhook caution

`GET /health?check=telegram` is read-only. It currently reports `webhookMatches: false`; the current webhook is therefore not this Worker URL. The existing `/setup` page can inspect the webhook, and its separate confirmation action changes it. Do not switch the webhook until the current bot host and all existing bot features have been reviewed and the bot owner explicitly authorizes the switch. The new handler listens for `message`, `pre_checkout_query`, and `callback_query` updates.

## Upload and moderation

Users send audio or MP3 files to the bot. The Worker stores a pending Telegram file identifier, asks the uploader to confirm they have redistribution rights, then offers admins approve/reject buttons. Only approved tracks are posted by the bot to `CHANNEL_ID` and exposed by catalog APIs. The Worker never downloads or stores audio at upload/approval time; Telegram `file_id` remains server-side.

## Streaming limit

The official standard Bot API documents `getFile` download up to 20 MB. Larger files can be copied inside Telegram by `file_id` but cannot be downloaded through this Worker flow. The stream endpoint returns HTTP 413 for oversized tracks. The Worker passes the browser `Range` header upstream and streams the Telegram response body instead of buffering it; actual gateway support for range/seek needs a real-device/live-file test. The short-lived stream signature acts as a bearer URL and must not be logged/shared.

## Verify locally

```sh
npm test
npx wrangler deploy --dry-run
```

The tests mock Telegram and D1; they do not switch webhooks, send real channel content, or complete payments. Live end-to-end validation requires authorized Worker secrets, private channel, admin IDs, and a test Telegram user.
