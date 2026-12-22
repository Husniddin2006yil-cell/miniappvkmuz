// Подписанный initData, запросы к Worker и «поддельный» Telegram для тестов.
const encoder = new TextEncoder();
export const BOT_TOKEN = "local_test_token_for_mock_requests_only";

async function hmac(keyBytes, data) {
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(data)));
}

const hex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");

export async function signedInitData(user = {}, botToken = BOT_TOKEN) {
  const params = new URLSearchParams();
  params.set("auth_date", String(Math.floor(Date.now() / 1000)));
  params.set("user", JSON.stringify({ id: 12345, first_name: "Test", ...user }));
  const checkString = Array.from(params.entries())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
  const secret = await hmac(encoder.encode("WebAppData"), botToken);
  params.set("hash", hex(await hmac(secret, checkString)));
  return params.toString();
}

export async function webhookSecret(botToken = BOT_TOKEN) {
  return Buffer.from(await hmac(encoder.encode("VKMUSICX Telegram webhook v1"), botToken)).toString("base64url");
}

export function post(path, body, headers = {}, origin = "https://worker.test") {
  return new Request(`${origin}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

// Подменяет globalThis.fetch: методы Bot API идут в handler, скачивание файлов — из `files`.
export function installFakeTelegram({ handler = async () => ({}), files = new Map() } = {}) {
  const previous = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url);
    if (url.hostname !== "api.telegram.org") return previous(input, init);

    if (url.pathname.includes("/file/bot")) {
      const path = url.pathname.split(/\/file\/bot[^/]+\//)[1];
      const bytes = files.get(path);
      if (!bytes) return new Response("not found", { status: 404 });
      const range = new Headers(init.headers || {}).get("Range");
      const match = range && /^bytes=(\d*)-(\d*)$/.exec(range);
      if (match) {
        const start = match[1] === "" ? Math.max(0, bytes.length - Number(match[2])) : Number(match[1]);
        const end = match[1] === "" || match[2] === "" ? bytes.length - 1 : Math.min(Number(match[2]), bytes.length - 1);
        if (start >= bytes.length) return new Response(null, { status: 416 });
        return new Response(bytes.slice(start, end + 1), {
          status: 206,
          headers: { "Content-Range": `bytes ${start}-${end}/${bytes.length}`, "Content-Length": String(end - start + 1) },
        });
      }
      return new Response(bytes, { status: 200, headers: { "Content-Length": String(bytes.length), "Content-Type": "application/octet-stream" } });
    }

    const method = url.pathname.split("/").pop();
    const payload = init.body ? JSON.parse(init.body) : {};
    calls.push({ method, payload });
    let result;
    if (method === "getFile") result = { file_path: `files/${payload.file_id}` };
    else result = await handler(method, payload);
    return new Response(JSON.stringify({ ok: true, result }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  return { calls, restore() { globalThis.fetch = previous; } };
}
