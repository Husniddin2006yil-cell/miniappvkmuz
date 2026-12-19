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
   - Version schema changes with ordered SQL files and apply via `wrangler d1 migrations apply` for an existing Wrangler project. Keep use of the existing CLI and existing database ID.
