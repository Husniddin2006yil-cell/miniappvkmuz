import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";
import { installEmptyOpenCatalogs } from "./helpers/open-catalogs.js";

test.beforeEach(t => installEmptyOpenCatalogs(t));

const BOT_TOKEN = "local_test_token_for_mock_requests_only";
const encoder = new TextEncoder();

async function hmac(keyBytes, data) {
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(data)));
}

function hex(bytes) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

async function signedInitData(userId = 12345, startParam = "") {
  const params = new URLSearchParams();
  params.set("auth_date", String(Math.floor(Date.now() / 1000)));
  params.set("user", JSON.stringify({ id: userId, first_name: "Тест" }));
  if (startParam) params.set("start_param", startParam);
  const checkString = Array.from(params.entries())
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
  const secret = await hmac(encoder.encode("WebAppData"), BOT_TOKEN);
  params.set("hash", hex(await hmac(secret, checkString)));
  return params.toString();
}

async function webhookSecret() {
  const digest = await hmac(encoder.encode("VKMUSICX Telegram webhook v1"), BOT_TOKEN);
  return Buffer.from(digest).toString("base64url");
}

function jsonRequest(path, body, headers = {}) {
  return new Request(`https://worker.test${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function makeDb({ first = async () => null, run = async () => ({ meta: { changes: 1 } }), batch = async () => [], all = async () => ({ results: [] }) } = {}) {
  const calls = [];
  const db = {
    calls,
    prepare(sql) {
      const statement = {
        sql,
        values: [],
        bind(...values) { this.values = values; return this; },
        async first() { calls.push({ kind: "first", sql: this.sql, values: this.values }); return first(this.sql, this.values); },
        async run() { calls.push({ kind: "run", sql: this.sql, values: this.values }); return run(this.sql, this.values); },
        async all() { calls.push({ kind: "all", sql: this.sql, values: this.values }); return all(this.sql, this.values); },
      };
      return statement;
    },
    async batch(statements) {
      const normalized = statements.map(s => ({ sql: s.sql, values: s.values }));
      calls.push({ kind: "batch", statements: normalized });
      return batch(normalized);
    },
  };
  return db;
}

function mockTelegram(t, handler) {
  const previous = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const method = new URL(input).pathname.split("/").pop();
    const payload = init.body ? JSON.parse(init.body) : {};
    const result = await handler(method, payload);
    return new Response(JSON.stringify({ ok: true, result }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  t.after(() => { globalThis.fetch = previous; });
}

test("basic health reports configured services without exposing credentials", async () => {
  const response = await worker.fetch(new Request("https://worker.test/health"), {
    DB: makeDb(), BOT_TOKEN,
  });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.configured, true);
  assert.equal(JSON.stringify(body).includes(BOT_TOKEN), false);
});

test("Mini App auth rejects invalid initData and safely attaches signed startapp referrals", async () => {
  const db = makeDb({ first: async () => { throw new Error("DB must not be queried"); } });
  const response = await worker.fetch(jsonRequest("/api/status", { initData: "invalid" }), { DB: db, BOT_TOKEN });
  assert.equal(response.status, 401);
  assert.equal(db.calls.length, 0);

  const referralDb = makeDb({
    first: async (sql, values) => {
      if (sql.includes("SELECT 1 AS ok WHERE EXISTS") && values[0] === "12345") return null;
      if (sql.includes("SELECT 1 AS ok WHERE EXISTS") && values[0] === "987654") return { ok: 1 };
      if (sql.includes("SELECT COUNT(*) AS total FROM referrals")) return { total: 0 };
      if (sql.includes("SELECT COUNT(*)") && sql.includes("payments")) return { n: 0 };
      return null;
    },
    run: async (sql, values) => {
      if (sql.startsWith("INSERT OR IGNORE INTO referrals")) {
        assert.deepEqual(values.slice(0, 2), ["12345", "987654"]);
        return { meta: { changes: 1 } };
      }
      return { meta: { changes: 1 } };
    },
  });
  const referralResponse = await worker.fetch(jsonRequest("/api/me", {
    initData: await signedInitData(12345, "r987654"),
  }), { DB: referralDb, BOT_TOKEN });
  assert.equal(referralResponse.status, 200);
  const referralInsert = referralDb.calls.find(call => call.sql?.startsWith("INSERT OR IGNORE INTO referrals"));
  const userTouch = referralDb.calls.find(call => call.sql?.startsWith("INSERT INTO app_users"));
  assert.ok(referralInsert, "the signed startapp referrer must be attached");
  assert.ok(userTouch, "the normal Mini App user initialization still runs");
  assert.ok(referralDb.calls.indexOf(referralInsert) < referralDb.calls.indexOf(userTouch), "attach referral before marking invitee known");
});

test("valid signed initData creates a recurring XTR invoice at the fixed plan price", async t => {
  const db = makeDb({
    first: async sql => {
      if (sql.includes("SELECT COUNT(*)")) return { total: 0 };
      return null;
    },
  });
  let invoicePayload;
  mockTelegram(t, async (method, payload) => {
    assert.equal(method, "createInvoiceLink");
    invoicePayload = payload;
    return "https://t.me/$local-test-invoice";
  });

  const response = await worker.fetch(jsonRequest("/api/create-invoice", {
    plan: "pro",
    initData: await signedInitData(),
  }), { DB: db, BOT_TOKEN });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.stars, 99);
  assert.equal(body.invoiceUrl, "https://t.me/$local-test-invoice");
  assert.equal(invoicePayload.currency, "XTR");
  assert.equal(invoicePayload.provider_token, "");
  assert.equal(invoicePayload.subscription_period, 2_592_000);
  assert.deepEqual(invoicePayload.prices, [{ label: "PRO / 30 дней", amount: 99 }]);
});

test("Telegram diagnostic checks D1, bot identity, and webhook URL without changing it", async t => {
  const db = makeDb({ first: async () => ({ ok: 1 }) });
  const calls = [];
  mockTelegram(t, async method => {
    calls.push(method);
    if (method === "getMe") return { id: 123, username: "VkMuzicXbot" };
    if (method === "getWebhookInfo") return { url: "https://worker.test/telegram/webhook" };
    throw new Error(`Unexpected method: ${method}`);
  });

  const response = await worker.fetch(new Request("https://worker.test/health?check=telegram"), { DB: db, BOT_TOKEN });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.database, true);
  assert.equal(body.botUsername, "VkMuzicXbot");
  assert.equal(body.webhookMatches, true);
  assert.deepEqual(calls.sort(), ["getMe", "getWebhookInfo"].sort());
});

test("a duplicate successful-payment charge cannot activate a second time", async t => {
  const db = makeDb({
    first: async sql => {
      if (sql.includes("SELECT update_id")) return null;
      if (sql.includes("SELECT order_id")) return {
        order_id: "order-1", tg_user_id: "12345", plan: "pro", amount: 99, currency: "XTR",
      };
      if (sql.includes("SELECT subscription_charge_id")) return null;
      return null;
    },
    batch: async statements => {
      assert.match(statements[1].sql, /WHERE changes\(\) = 1/);
      return [{ meta: { changes: 0 } }, { meta: { changes: 0 } }, { meta: { changes: 0 } }];
    },
  });
  mockTelegram(t, async () => { throw new Error("Duplicate charge must not send another receipt"); });

  const update = {
    update_id: 9001,
    message: {
      from: { id: 12345 },
      chat: { id: 12345 },
      successful_payment: {
        invoice_payload: "order-1",
        telegram_payment_charge_id: "charge-1",
        currency: "XTR",
        total_amount: 99,
        is_recurring: true,
        is_first_recurring: true,
        subscription_expiration_date: Math.floor(Date.now() / 1000) + 2_592_000,
      },
    },
  };
  const response = await worker.fetch(jsonRequest("/telegram/webhook", update, {
    "X-Telegram-Bot-Api-Secret-Token": await webhookSecret(),
  }), { DB: db, BOT_TOKEN });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "ok");
  assert.equal(db.calls.filter(call => call.kind === "batch").length, 1);
});

// ---------- Музыкальная библиотека ----------

async function webhookRequest(update, env) {
  return worker.fetch(jsonRequest("/telegram/webhook", update, {
    "X-Telegram-Bot-Api-Secret-Token": await webhookSecret(),
  }), env);
}

test("search requires valid Mini App initData and never touches the database without it", async () => {
  const db = makeDb({ all: async () => { throw new Error("DB must not be queried"); } });
  const response = await worker.fetch(jsonRequest("/api/search", { initData: "invalid", query: "abc" }), { DB: db, BOT_TOKEN });
  assert.equal(response.status, 401);
  assert.equal(db.calls.length, 0);
});

test("search matches every word, escapes wildcards, and never leaks stream links", async () => {
  const db = makeDb({
    all: async sql => (sql.includes("hidden = 1") ? { results: [] } : { results: [{ id: 7, title: "Дорога", performer: "Ёлка", duration: 201 }] }),
  });
  const response = await worker.fetch(jsonRequest("/api/search", {
    initData: await signedInitData(),
    query: "  ЕЛКА  100%_дорога ",
  }), { DB: db, BOT_TOKEN });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.tracks.length, 1);
  assert.equal(body.tracks[0].title, "Дорога");
  assert.equal(body.tracks[0].streamUrl, undefined, "stream links are issued only by /api/play so the daily limit cannot be bypassed");
  assert.match(body.tracks[0].coverUrl, /\/api\/cover\?id=/);
  assert.equal(JSON.stringify(body).includes(BOT_TOKEN), false);

  const [call] = db.calls.filter(item => item.kind === "all");
  // Первое слово — «елка» + латинские написания, второе — с экранированными % и _.
  assert.equal(call.values[0], "%елка%");
  assert.ok(call.values.includes("%elka%"), "латинский вариант слова");
  assert.ok(call.values.includes("%100\\%\\_дорога%"), "спецсимволы LIKE экранированы");
  assert.equal(call.values.at(-2), 31);
  assert.equal(call.values.at(-1), 0);
});

test("an empty search returns the newest tracks", async () => {
  const db = makeDb({ all: async () => ({ results: [] }) });
  const response = await worker.fetch(jsonRequest("/api/search", { initData: await signedInitData(), query: "" }), { DB: db, BOT_TOKEN });
  assert.equal(response.status, 200);
  const [call] = db.calls.filter(item => item.kind === "all");
  assert.match(call.sql, /ORDER BY added_at DESC/);
  assert.doesNotMatch(call.sql, /LIKE/);
});

test("home catalog loads tracks in 30-item pages and reports when another page exists", async () => {
  const rows = Array.from({ length: 31 }, (_, index) => ({ id: index + 1, title: `Track ${index + 1}`, performer: "Artist", duration: 120 }));
  const db = makeDb({
    all: async (sql, values) => {
      if (sql.includes("hidden = 1")) return { results: [] };
      const limit = values.at(-2);
      const offset = values.at(-1);
      return { results: rows.slice(offset, offset + limit) };
    },
  });
  const initData = await signedInitData();
  const env = { DB: db, BOT_TOKEN };

  const first = await worker.fetch(jsonRequest("/api/search", { initData, query: "", offset: 0 }), env);
  const firstBody = await first.json();
  assert.equal(firstBody.tracks.length, 30);
  assert.equal(firstBody.hasMore, true);
  assert.equal(firstBody.nextOffset, 30);
  assert.equal(firstBody.tracks[0].title, "Track 1");
  assert.equal(firstBody.tracks[29].title, "Track 30");

  const second = await worker.fetch(jsonRequest("/api/search", { initData, query: "", offset: firstBody.nextOffset }), env);
  const secondBody = await second.json();
  assert.equal(secondBody.tracks.length, 1);
  assert.equal(secondBody.hasMore, false);
  assert.equal(secondBody.nextOffset, 31);
  assert.equal(secondBody.tracks[0].title, "Track 31");
});

test("stream proxies Telegram audio with Range support and rejects bad tokens", async t => {
  const db = makeDb({
    all: async () => ({ results: [{ id: 5, title: "T", performer: "", duration: 10 }] }),
    first: async sql => sql.includes("FROM tracks WHERE id") ? { file_id: "FILE1", mime_type: "audio/mpeg" } : null,
  });
  const env = { DB: db, BOT_TOKEN };
  const play = await worker.fetch(jsonRequest("/api/play", { initData: await signedInitData(), trackId: 5 }), env);
  assert.equal(play.status, 200);
  const { streamUrl, remaining } = await play.json();
  assert.equal(remaining, null);
  assert.match(streamUrl, /^https:\/\/worker\.test\/api\/stream\?id=5&t=\d+\./);

  const seen = [];
  const previous = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    seen.push({ url: String(input), range: init.headers?.Range });
    if (String(input).endsWith("/getFile")) {
      return new Response(JSON.stringify({ ok: true, result: { file_path: "music/file_1.mp3" } }), { status: 200 });
    }
    return new Response("abc", { status: 206, headers: { "Content-Range": "bytes 0-2/10", "Content-Length": "3" } });
  };
  t.after(() => { globalThis.fetch = previous; });

  const ok = await worker.fetch(new Request(streamUrl, { headers: { Range: "bytes=0-2", Origin: "https://app.test" } }), env);
  assert.equal(ok.status, 206);
  assert.equal(ok.headers.get("Content-Type"), "audio/mpeg");
  assert.equal(ok.headers.get("Content-Range"), "bytes 0-2/10");
  assert.equal(ok.headers.get("Access-Control-Allow-Origin"), "https://app.test");
  assert.equal(await ok.text(), "abc");
  const download = seen.find(item => item.url.includes("/file/bot"));
  assert.equal(download.range, "bytes=0-2");
  assert.ok(download.url.endsWith("/music/file_1.mp3"));

  const tampered = new URL(streamUrl);
  tampered.searchParams.set("id", "6");
  assert.equal((await worker.fetch(new Request(tampered), env)).status, 403);
  assert.equal((await worker.fetch(new Request("https://worker.test/api/stream?id=5&t=1.bad"), env)).status, 403);
});

test("a track request is stored once and forwarded to the administrators", async t => {
  const stored = [];
  const db = makeDb({
    first: async (sql, values) => {
      if (sql.includes("norm_query = ?")) return stored.includes(values[1]) ? { id: 1 } : null;
      if (sql.includes("COUNT(*)")) return { total: 0 };
      return null;
    },
    run: async (sql, values) => {
      if (sql.startsWith("INSERT INTO music_requests")) { stored.push(values[2]); return { meta: { changes: 1, last_row_id: 1 } }; }
      return { meta: { changes: 1 } };
    },
  });
  const messages = [];
  mockTelegram(t, async (method, payload) => { messages.push({ method, payload }); return {}; });
  const env = { DB: db, BOT_TOKEN, ADMIN_IDS: "111, 222" };

  const first = await worker.fetch(jsonRequest("/api/request", { initData: await signedInitData(), query: "  Ёлка   Дорога " }), env);
  assert.deepEqual(await first.json(), { ok: true, id: 1, duplicate: false });
  assert.deepEqual(stored, ["елка дорога"]);
  assert.deepEqual(messages.map(m => m.payload.chat_id).sort(), [111, 222]);
  assert.match(messages[0].payload.text, /Ёлка Дорога/);

  const second = await worker.fetch(jsonRequest("/api/request", { initData: await signedInitData(), query: "елка дорога" }), env);
  assert.equal((await second.json()).duplicate, true);
  assert.equal(messages.length, 2);
});

test("track requests reject empty text and enforce the daily limit", async t => {
  mockTelegram(t, async () => ({}));
  const initData = await signedInitData();
  const empty = await worker.fetch(jsonRequest("/api/request", { initData, query: " " }), { DB: makeDb(), BOT_TOKEN });
  assert.equal(empty.status, 400);

  const limited = makeDb({ first: async sql => sql.includes("COUNT(*)") ? { total: 10 } : null });
  const response = await worker.fetch(jsonRequest("/api/request", { initData, query: "some song" }), { DB: limited, BOT_TOKEN });
  assert.equal(response.status, 429);
  assert.equal(limited.calls.some(call => call.sql.startsWith("INSERT INTO music_requests")), false);
});

test("channel audio posts are indexed and fulfil matching open requests", async t => {
  const db = makeDb({
    run: async sql => sql.startsWith("INSERT OR IGNORE INTO tracks") ? { meta: { changes: 1, last_row_id: 42 } } : { meta: { changes: 1 } },
    all: async () => ({ results: [
      { id: 3, tg_user_id: "555", query: "Ёлка Дорога", norm_query: "елка дорога" },
      { id: 4, tg_user_id: "666", query: "other song", norm_query: "other song" },
    ] }),
  });
  const sent = [];
  mockTelegram(t, async (method, payload) => { sent.push({ method, payload }); return {}; });

  const response = await webhookRequest({
    update_id: 1,
    channel_post: {
      message_id: 9, chat: { id: -1001, type: "channel" },
      audio: { file_id: "F", file_unique_id: "U", title: "Дорога", performer: "Ёлка", duration: 200, mime_type: "audio/mpeg", file_size: 1000 },
    },
  }, { DB: db, BOT_TOKEN, CHANNEL_ID: "-1001" });
  assert.equal(response.status, 200);

  const insert = db.calls.find(call => call.sql?.startsWith("INSERT OR IGNORE INTO tracks"));
  assert.equal(insert.values[0], "U");
  assert.equal(insert.values[7], "елка дорога");
  assert.equal(db.calls.filter(call => call.sql?.startsWith("UPDATE music_requests")).length, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].payload.chat_id, 555);
  assert.match(sent[0].payload.text, /Ёлка — Дорога/);
});

test("audio posted in a different channel is not indexed", async t => {
  const db = makeDb();
  mockTelegram(t, async () => ({}));
  await webhookRequest({
    update_id: 2,
    channel_post: { message_id: 1, chat: { id: -999, type: "channel" }, audio: { file_id: "F", file_unique_id: "U", title: "x" } },
  }, { DB: db, BOT_TOKEN, CHANNEL_ID: "-1001" });
  assert.equal(db.calls.some(call => call.sql?.startsWith("INSERT OR IGNORE INTO tracks")), false);
});

test("music posts from every configured source channel are indexed into the same catalog", async t => {
  const db = makeDb({
    run: async sql => sql.startsWith("INSERT OR IGNORE INTO tracks") ? { meta: { changes: 1, last_row_id: 42 } } : { meta: { changes: 1 } },
  });
  mockTelegram(t, async () => ({}));
  const env = { DB: db, BOT_TOKEN, CHANNEL_ID: "-1001", CHANNEL_IDS: "-1001, -1002" };

  for (const [id, channelId] of [[10, "-1001"], [11, "-1002"]]) {
    await webhookRequest({
      update_id: id,
      channel_post: { message_id: id, chat: { id: Number(channelId), type: "channel" }, audio: { file_id: `F${id}`, file_unique_id: `U${id}`, title: `Track ${id}` } },
    }, env);
  }
  const inserted = db.calls.filter(call => call.sql?.startsWith("INSERT OR IGNORE INTO tracks"));
  assert.equal(inserted.length, 2);
  assert.deepEqual(inserted.map(call => call.values[8]), ["-1001", "-1002"]);

  await webhookRequest({
    update_id: 12,
    channel_post: { message_id: 12, chat: { id: -999, type: "channel" }, audio: { file_id: "F12", file_unique_id: "U12", title: "Not allowed" } },
  }, env);
  assert.equal(db.calls.filter(call => call.sql?.startsWith("INSERT OR IGNORE INTO tracks")).length, 2);
});

test("an administrator's private audio is published to the channel and indexed; a regular user's audio is never published directly", async t => {
  const db = makeDb({
    run: async sql => sql.startsWith("INSERT OR IGNORE INTO tracks") ? { meta: { changes: 1, last_row_id: 8 } } : { meta: { changes: 1 } },
  });
  const sent = [];
  mockTelegram(t, async (method, payload) => {
    sent.push({ method, payload });
    if (method === "sendAudio") return { message_id: 77, chat: { id: -1001 }, audio: { file_id: "NEW", file_unique_id: "U1", title: "Song", performer: "Band", duration: 5 } };
    return {};
  });
  const env = { DB: db, BOT_TOKEN, CHANNEL_ID: "-1001", ADMIN_IDS: "12345" };
  const audioMessage = userId => ({
    update_id: userId,
    message: { from: { id: userId }, chat: { id: userId, type: "private" }, audio: { file_id: "OLD", file_unique_id: "U1" } },
  });

  await webhookRequest(audioMessage(12345), env);
  const upload = sent.find(item => item.method === "sendAudio");
  assert.equal(upload.payload.chat_id, "-1001");
  assert.equal(upload.payload.audio, "OLD");
  assert.ok(db.calls.some(call => call.sql?.startsWith("INSERT OR IGNORE INTO tracks")));
  assert.match(sent.at(-1).payload.text, /Band — Song/);

  // Обычный пользователь не может опубликовать трек сам: только заявка администратору.
  sent.length = 0;
  db.calls.length = 0;
  await webhookRequest(audioMessage(999), env);
  assert.equal(sent.some(item => item.method === "sendAudio" && item.payload.chat_id === "-1001"), false);
  assert.equal(db.calls.some(call => call.sql?.startsWith("INSERT OR IGNORE INTO tracks")), false);
});

test("the webhook subscribes to channel posts so the library can be indexed", async t => {
  let payload;
  mockTelegram(t, async (method, body) => {
    if (method === "setWebhook") payload = body;
    return { url: "", pending_update_count: 0 };
  });
  const response = await worker.fetch(new Request("https://worker.test/_admin/set-webhook", {
    method: "POST",
    headers: { Authorization: `Bearer ${BOT_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ confirm: true }),
  }), { DB: makeDb(), BOT_TOKEN });
  assert.equal(response.status, 200);
  assert.ok(payload.allowed_updates.includes("channel_post"));
  assert.ok(payload.allowed_updates.includes("pre_checkout_query"));
  assert.ok(payload.allowed_updates.includes("callback_query"), "кнопки «Одобрить/Отклонить» требуют callback_query");
});
