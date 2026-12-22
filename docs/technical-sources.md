# Technical source notes

Sources reviewed while planning the Telegram music storage and proxy implementation (checked 2026-12-19).

1. Telegram Bot API — https://core.telegram.org/bots/api
   - `getFile` standard Bot API download limit: 20 MB.
   - Re-sending a Telegram-hosted file by `file_id` does not impose a size limit for send operations, but `file_id` belongs to the same bot and cannot be transferred across bots.
   - Telegram documents Local Bot API server as the option for downloads without a size limit.
   - The documentation does not guarantee HTTP Range behavior for the file download gateway; actual Range/seek must be live-tested.
2. Cloudflare Workers platform limits — https://developers.cloudflare.com/workers/platform/limits/
   - Workers do not impose a response-body size limit; stream responses rather than buffer them. Per-isolate memory is 128 MB. Duration is not capped for a request while the client remains connected.
3. Cloudflare D1 migrations — https://developers.cloudflare.com/d1/reference/migrations/
   - Version schema changes with ordered SQL files and apply via `wrangler d1 migrations apply` for an existing Wrangler project. Applied migration filenames are recorded in `d1_migrations`; Wrangler's migration utility creates the ledger with an integer ID, unique migration name, and timestamp.
4. Cloudflare Workers Wrangler configuration — https://developers.cloudflare.com/workers/wrangler/configuration/#d1-databases
   - A Worker accesses D1 by the binding name in `env` and the D1 UUID configured in Wrangler.
5. Cloudflare D1 Time Travel — https://developers.cloudflare.com/d1/reference/time-travel/
   - Time Travel is automatically enabled; current bookmarks identify a database point-in-time state for recovery. Retention is plan-dependent (7 days Free, 30 days Paid).
6. Cloudflare Pages Direct Upload API — https://developers.cloudflare.com/pages/configuration/api/
   - Asset manifest paths must begin with `/`; each hash is 32 lowercase hexadecimal characters. Wrangler's recommended hash is `blake3(base64(bytes) + extension).slice(0, 32)`. Direct upload obtains a short-lived upload JWT, checks missing hashes, uploads assets, upserts hashes, then creates a deployment with the manifest.
7. Cloudflare Pages Direct Upload guide — https://developers.cloudflare.com/pages/get-started/direct-upload/
   - A Direct Upload Pages project cannot later be switched to Git integration; a separate project would be required for that change.
8. Cloudflare Workers multipart upload metadata — https://developers.cloudflare.com/workers/configuration/multipart-upload-metadata/
   - When updating a Worker script, `keep_bindings: ["secret_text"]` in multipart metadata preserves existing secret-text bindings without retrieving or retransmitting their values. Non-secret bindings that must remain should be explicitly represented in metadata.
9. Cloudflare Workers Script Update API — https://developers.cloudflare.com/api/resources/workers/subresources/scripts/methods/update/
   - Multipart `PUT /accounts/{account_id}/workers/scripts/{script_name}` accepts Worker metadata and module files; preserve the existing D1 binding and update `MINI_APP_URL` while keeping secret bindings intact.
10. Cloudflare Wrangler Pages upload implementation — https://raw.githubusercontent.com/cloudflare/workers-sdk/main/packages/wrangler/src/pages/upload.ts
   - Confirms the Direct Upload sequence and request payloads for checking missing asset hashes, base64 asset uploads, hash upserts, and the deployment multipart manifest.
11. Telegram Mini Apps — https://core.telegram.org/bots/webapps
   - The official validation secret is HMAC-SHA-256 with the bot token as the key and `WebAppData` as the data; compute the final HMAC over the alphabetically sorted `key=value` lines, excluding only `hash`.

## Verified production resources (2026-12-19)

The authorized Cloudflare account associated with the project's Workers hostname contains Worker `vkmuzpremium-stars-payments`, bound to D1 `vkmuzpremium_stars` with UUID `f8a289d5-0e8f-442f-8d89-25b142270e5f`. The D1 database already contained payment tables (`orders`, `payments`, `subscriptions`, and `webhook_updates`). The shell's Wrangler credential belongs to a different Cloudflare account; use the authorized Cloudflare MCP account for production resource operations.

Before migration, the D1 had 89 `orders` and 53 `webhook_updates`; the other two payment tables had zero rows. The exact legacy table columns matched migration `0001_existing_stars.sql`. A pre-migration Time Travel bookmark was taken. The Wrangler-compatible `d1_migrations` table was absent, so it was created and migrations `0001_existing_stars.sql` and `0002_music_platform.sql` were applied additively through the D1 query API and verified. Existing row counts remained 89 orders and 53 webhook updates. New music tables and indexes were confirmed.

Pages project `miniappvkmuz` was created in the authorized account for Direct Upload, with production branch label `feature/miniappvkmuz-music-platform`; its subdomain is `miniappvkmuz.pages.dev`. Worker secret bindings `CHANNEL_ID`, `ADMIN_IDS`, and a random `STREAM_SECRET` were added; the existing `BOT_TOKEN` secret remains present. Secret values are deliberately not recorded here.
