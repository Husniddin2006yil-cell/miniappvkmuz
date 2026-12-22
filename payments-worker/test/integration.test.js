// Интеграционные тесты: настоящий код Worker + настоящая схема + настоящий SQLite (через node:sqlite).
// Telegram подменён. Требуется Node 22.5+; на более старых версиях тесты пропускаются.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../worker.js";
import { BOT_TOKEN, signedInitData, webhookSecret, post, installFakeTelegram } from "./helpers/telegram.js";

let createD1 = null;
try {
  ({ createD1 } = await import("./helpers/d1.js"));
} catch {
  console.warn("node:sqlite недоступен — интеграционные тесты пропущены");
}
const it = createD1 ? test : test.skip;

const AUDIO_BYTES = new Uint8Array(Array.from({ length: 64 }, (_, i) => i));
let updateCounter = 1000;

function setup(t, extraEnv = {}, handler = async () => ({})) {
  const db = createD1();
  const env = { DB: db, BOT_TOKEN, MINI_APP_URL: "https://app.test", ...extraEnv };
  const files = new Map();
  const tg = installFakeTelegram({ handler, files });
  t.after(() => tg.restore());
  return { db, env, tg, files };
}

async function api(env, path, user, body = {}) {
  const response = await worker.fetch(post(path, { initData: await signedInitData(user), ...body }), env);
  return { status: response.status, body: await response.json() };
}

function addTracks(db, count, { withFiles } = {}) {
  for (let i = 1; i <= count; i++) {
    db.sqlite.prepare(
      "INSERT INTO tracks (file_unique_id, file_id, title, performer, duration, file_size, mime_type, search_text, added_at) VALUES (?, ?, ?, ?, ?, ?, 'audio/mpeg', ?, ?)"
    ).run(`u${i}`, `AUD${i}`, `Song ${i}`, `Band ${i % 3}`, 100 + i, AUDIO_BYTES.length, `band ${i % 3} song ${i}`, 1_000_000 + i);
    withFiles?.set(`files/AUD${i}`, AUDIO_BYTES);
  }
}

function giveSubscription(db, userId, plan, { expiresInDays = 20 } = {}) {
  db.sqlite.prepare(
    "INSERT INTO subscriptions (tg_user_id, plan, status, expires_at, auto_renew, subscription_charge_id, last_charge_id, updated_at) VALUES (?, ?, 'active', ?, 1, 'c1', 'c1', ?)"
  ).run(String(userId), plan, Math.floor(Date.now() / 1000) + expiresInDays * 86_400, Math.floor(Date.now() / 1000));
}

async function sendWebhook(env, update) {
  const response = await worker.fetch(
    post("/telegram/webhook", { update_id: ++updateCounter, ...update }, { "X-Telegram-Bot-Api-Secret-Token": await webhookSecret() }),
    env,
  );
  assert.equal(response.status, 200);
}

const privateMessage = (user, text) => ({ message: { from: user, chat: { id: user.id, type: "private" }, text } });

it("schema.sql can be applied repeatedly without errors", () => {
  const db = createD1(); // уже применяет схему один раз
  const schema = readFileSync(new URL("../schema.sql", import.meta.url), "utf8");
  db.sqlite.exec(schema);
  db.sqlite.exec(schema);
  const tables = db.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(row => row.name);
  for (const name of ["tracks", "track_covers", "favorites", "playlists", "playlist_tracks", "user_settings", "play_log", "music_requests"]) {
    assert.ok(tables.includes(name), `table ${name} exists`);
  }
});

it("/api/me creates the account view, remembers the language and rejects unknown languages", async t => {
  const { env } = setup(t);
  const user = { id: 1, language_code: "uz" };

  const first = await api(env, "/api/me", user);
  assert.equal(first.status, 200);
  assert.equal(first.body.plan, "free");
  assert.equal(first.body.lang, "uz");
  assert.deepEqual(first.body.limits, { dailyPlays: 20, dailyRequests: 3, favorites: 20, playlists: 0, playlistTracks: 0, downloads: false });
  assert.deepEqual(first.body.usage, { playsToday: 0, requestsToday: 0, favorites: 0 });

  const changed = await api(env, "/api/settings", user, { lang: "en" });
  assert.deepEqual(changed.body, { ok: true, lang: "en" });
  assert.equal((await api(env, "/api/me", user)).body.lang, "en", "the saved choice wins over the Telegram language");

  const bad = await api(env, "/api/settings", user, { lang: "de" });
  assert.equal(bad.status, 400);
});

it("free plan: 20 distinct tracks per day, replays are free, the 21st is blocked in the user's language", async t => {
  const { db, env } = setup(t);
  addTracks(db, 22);
  const user = { id: 2, language_code: "uz" };

  for (let i = 1; i <= 20; i++) {
    const play = await api(env, "/api/play", user, { trackId: i });
    assert.equal(play.status, 200, `track ${i}`);
    assert.equal(play.body.remaining, 20 - i);
    assert.match(play.body.streamUrl, /\/api\/stream\?id=\d+&t=/);
  }
  const replay = await api(env, "/api/play", user, { trackId: 1 });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.remaining, 0);

  const blocked = await api(env, "/api/play", user, { trackId: 21 });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.code, "play_limit");
  assert.match(blocked.body.error, /Kunlik tinglash limiti \(20\)/);

  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM play_log WHERE tg_user_id = '2'").get().n, 20);
  assert.equal((await api(env, "/api/me", user)).body.usage.playsToday, 20);
  assert.equal((await api(env, "/api/play", user, { trackId: 9999 })).status, 404);
});

it("the free limit can be changed with FREE_DAILY_PLAYS and PRO listens without a limit", async t => {
  const { db, env } = setup(t, { FREE_DAILY_PLAYS: "2" });
  addTracks(db, 5);
  const free = { id: 3 };
  assert.equal((await api(env, "/api/play", free, { trackId: 1 })).status, 200);
  assert.equal((await api(env, "/api/play", free, { trackId: 2 })).status, 200);
  const third = await api(env, "/api/play", free, { trackId: 3 });
  assert.equal(third.status, 429);
  assert.match(third.body.error, /\(2\)/);

  giveSubscription(db, 4, "pro");
  for (let i = 1; i <= 5; i++) {
    const play = await api(env, "/api/play", { id: 4 }, { trackId: i });
    assert.equal(play.status, 200);
    assert.equal(play.body.remaining, null);
  }
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM play_log WHERE tg_user_id = '4'").get().n, 0);
});

it("an expired subscription falls back to the free plan", async t => {
  const { db, env } = setup(t);
  giveSubscription(db, 5, "premium", { expiresInDays: -1 });
  const me = await api(env, "/api/me", { id: 5 });
  assert.equal(me.body.plan, "free");
  assert.equal(me.body.limits.downloads, false);
});

it("favorites: add, list, remove, plan limit and unknown tracks", async t => {
  const { db, env } = setup(t);
  addTracks(db, 25);
  const user = { id: 6 };

  for (let i = 1; i <= 20; i++) assert.equal((await api(env, "/api/favorites", user, { action: "add", trackId: i })).status, 200);
  assert.equal((await api(env, "/api/favorites", user, { action: "add", trackId: 3 })).status, 200, "adding twice is harmless");
  const over = await api(env, "/api/favorites", user, { action: "add", trackId: 21 });
  assert.equal(over.status, 403);
  assert.equal(over.body.code, "fav_limit");

  const list = await api(env, "/api/favorites", user, { action: "list" });
  assert.equal(list.body.tracks.length, 20);
  assert.equal(list.body.ids.length, 20);
  assert.equal(list.body.tracks[0].id, 20, "newest first");

  await api(env, "/api/favorites", user, { action: "remove", trackId: 1 });
  assert.equal((await api(env, "/api/favorites", user, { action: "add", trackId: 21 })).status, 200);
  assert.equal((await api(env, "/api/favorites", user, { action: "add", trackId: 9999 })).status, 404);

  giveSubscription(db, 7, "premium");
  for (let i = 1; i <= 25; i++) assert.equal((await api(env, "/api/favorites", { id: 7 }, { action: "add", trackId: i })).status, 200);
});

it("playlists are PREMIUM-only, private to their owner and fully manageable", async t => {
  const { db, env } = setup(t);
  addTracks(db, 3);

  const free = await api(env, "/api/playlists", { id: 10 }, { action: "list" });
  assert.deepEqual(free.body, { locked: true, playlists: [] });
  const denied = await api(env, "/api/playlists", { id: 10 }, { action: "create", name: "X" });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.code, "premium_required");

  giveSubscription(db, 11, "premium");
  giveSubscription(db, 12, "premium");
  const owner = { id: 11 };
  const created = await api(env, "/api/playlists", owner, { action: "create", name: "  Мои   любимые  " });
  assert.equal(created.body.playlist.name, "Мои любимые");
  const id = created.body.playlist.id;

  assert.equal((await api(env, "/api/playlists", owner, { action: "create", name: "   " })).body.code, "pl_name");
  assert.equal((await api(env, "/api/playlists", owner, { action: "add", id, trackId: 1 })).body.added, true);
  assert.equal((await api(env, "/api/playlists", owner, { action: "add", id, trackId: 1 })).body.added, false);
  await api(env, "/api/playlists", owner, { action: "add", id, trackId: 2 });
  assert.equal((await api(env, "/api/playlists", owner, { action: "add", id, trackId: 777 })).status, 404);

  const got = await api(env, "/api/playlists", owner, { action: "get", id });
  assert.deepEqual(got.body.tracks.map(track => track.id), [2, 1]);

  assert.equal((await api(env, "/api/playlists", { id: 12 }, { action: "get", id })).status, 404, "another user cannot read it");
  assert.equal((await api(env, "/api/playlists", { id: 12 }, { action: "delete", id })).status, 404, "or delete it");

  await api(env, "/api/playlists", owner, { action: "rename", id, name: "Дорога" });
  await api(env, "/api/playlists", owner, { action: "remove", id, trackId: 2 });
  const list = await api(env, "/api/playlists", owner, { action: "list" });
  assert.deepEqual(list.body.playlists, [{ id, name: "Дорога", count: 1 }]);

  await api(env, "/api/playlists", owner, { action: "delete", id });
  assert.deepEqual((await api(env, "/api/playlists", owner, { action: "list" })).body.playlists, []);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM playlist_tracks").get().n, 0);
});

it("playlist count and size limits are enforced", async t => {
  const { db, env } = setup(t);
  addTracks(db, 2);
  giveSubscription(db, 13, "premium");
  const insert = db.sqlite.prepare("INSERT INTO playlists (tg_user_id, name, created_at) VALUES ('13', ?, 1)");
  for (let i = 0; i < 50; i++) insert.run(`P${i}`);
  const over = await api(env, "/api/playlists", { id: 13 }, { action: "create", name: "One more" });
  assert.equal(over.status, 403);
  assert.equal(over.body.code, "pl_limit");

  const first = db.sqlite.prepare("SELECT id FROM playlists LIMIT 1").get().id;
  const fill = db.sqlite.prepare("INSERT INTO playlist_tracks (playlist_id, track_id, added_at) VALUES (?, ?, 1)");
  for (let i = 100; i < 600; i++) fill.run(first, i);
  const full = await api(env, "/api/playlists", { id: 13 }, { action: "add", id: first, trackId: 1 });
  assert.equal(full.body.code, "pl_tracks_limit");
});

it("downloads are PREMIUM-only and the returned link really serves the whole file", async t => {
  const { db, env, files } = setup(t);
  addTracks(db, 1, { withFiles: files });

  const denied = await api(env, "/api/download", { id: 20 }, { trackId: 1 });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.code, "premium_required");

  giveSubscription(db, 21, "premium");
  const ok = await api(env, "/api/download", { id: 21 }, { trackId: 1 });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.track.title, "Song 1");
  assert.equal(ok.body.size, AUDIO_BYTES.length);

  const file = await worker.fetch(new Request(ok.body.streamUrl), env);
  assert.equal(file.status, 200);
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()), AUDIO_BYTES);

  const partial = await worker.fetch(new Request(ok.body.streamUrl, { headers: { Range: "bytes=10-19" } }), env);
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get("Content-Range"), "bytes 10-19/64");
  assert.deepEqual(new Uint8Array(await partial.arrayBuffer()), AUDIO_BYTES.slice(10, 20));
});

it("cover art is indexed from channel posts and served through a signed link", async t => {
  const { db, env, files } = setup(t, { CHANNEL_ID: "-1001" });
  files.set("files/THUMB1", new Uint8Array([9, 8, 7]));

  await sendWebhook(env, {
    channel_post: {
      message_id: 5, chat: { id: -1001, type: "channel" },
      audio: { file_id: "A1", file_unique_id: "UA1", title: "Дорога", performer: "Ёлка", duration: 200, thumbnail: { file_id: "THUMB1", file_unique_id: "T1", width: 90, height: 90 } },
    },
  });
  assert.equal(db.sqlite.prepare("SELECT thumb_file_id AS id FROM track_covers").get().id, "THUMB1");

  const search = await api(env, "/api/search", { id: 30 }, { query: "елка" });
  const [track] = search.body.tracks;
  assert.match(track.coverUrl, /\/api\/cover\?id=1&t=/);

  const cover = await worker.fetch(new Request(track.coverUrl), env);
  assert.equal(cover.status, 200);
  assert.deepEqual(new Uint8Array(await cover.arrayBuffer()), new Uint8Array([9, 8, 7]));

  const forged = new URL(track.coverUrl);
  forged.searchParams.set("id", "2");
  assert.equal((await worker.fetch(new Request(forged), env)).status, 403);
  const streamToken = await api(env, "/api/play", { id: 30 }, { trackId: 1 });
  const swapped = new URL(track.coverUrl);
  swapped.searchParams.set("t", new URL(streamToken.body.streamUrl).searchParams.get("t"));
  assert.equal((await worker.fetch(new Request(swapped), env)).status, 403, "a stream token cannot be reused as a cover token");
});

it("request limits depend on the plan and PREMIUM requests are marked for the admin", async t => {
  const sent = [];
  const { db, env } = setup(t, { ADMIN_IDS: "999" }, async (method, payload) => { sent.push({ method, payload }); return {}; });

  const free = { id: 40, first_name: "Free" };
  for (const query of ["song one", "song two", "song three"]) assert.equal((await api(env, "/api/request", free, { query })).status, 200);
  const blocked = await api(env, "/api/request", free, { query: "song four" });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.code, "request_limit");
  assert.match(blocked.body.error, /3/);
  assert.equal((await api(env, "/api/request", free, { query: "song one" })).body.duplicate, true, "duplicates do not count");

  giveSubscription(db, 41, "premium");
  sent.length = 0;
  const premium = await api(env, "/api/request", { id: 41, first_name: "Vip" }, { query: "rare song" });
  assert.equal(premium.status, 200);
  const adminMessage = sent.find(item => item.payload.chat_id === 999);
  assert.match(adminMessage.payload.text, /⭐ PREMIUM/);
  assert.match(adminMessage.payload.text, /rare song/);

  sent.length = 0;
  await sendWebhook(env, privateMessage({ id: 999, language_code: "en" }, "/requests"));
  const listing = sent.at(-1).payload.text;
  assert.match(listing, /^Open requests \(4\):/);
  assert.ok(listing.indexOf("rare song") < listing.indexOf("song one"), "PREMIUM requests come first");
  assert.match(listing, /#4 ⭐ — rare song/);
});

it("the bot answers in the user's language and the saved choice overrides the Telegram language", async t => {
  const sent = [];
  const { env } = setup(t, {}, async (method, payload) => { sent.push({ method, payload }); return {}; });
  const lastText = () => sent.at(-1).payload.text;

  await sendWebhook(env, privateMessage({ id: 50, language_code: "uz" }, "/start"));
  assert.match(lastText(), /qidiring va tinglang/);
  assert.equal(sent.at(-1).payload.reply_markup.inline_keyboard[0][0].text, "Mini App'ni ochish");

  await sendWebhook(env, privateMessage({ id: 51, language_code: "en" }, "/start"));
  assert.match(lastText(), /search and listen to music/);
  await sendWebhook(env, privateMessage({ id: 52, language_code: "de" }, "/terms"));
  assert.match(lastText(), /digital subscription terms/, "unknown languages fall back to English");
  await sendWebhook(env, privateMessage({ id: 53, language_code: "kk" }, "/support"));
  assert.match(lastText(), /Поддержка/, "Kazakh falls back to Russian");
  await sendWebhook(env, privateMessage({ id: 54 }, "/plan"));
  assert.match(lastText(), /Активной подписки/);

  await api(env, "/api/settings", { id: 55, language_code: "ru" }, { lang: "uz" });
  await sendWebhook(env, privateMessage({ id: 55, language_code: "ru" }, "/plan"));
  assert.match(lastText(), /faol obunangiz yo'q/);

  const terms = await worker.fetch(new Request("https://worker.test/terms?lang=en"), env);
  assert.match(await terms.text(), /digital subscription terms/);
});

it("a fulfilled request notifies the user in their saved language", async t => {
  const sent = [];
  const { env } = setup(t, { CHANNEL_ID: "-1001" }, async (method, payload) => { sent.push({ method, payload }); return {}; });
  await api(env, "/api/settings", { id: 60 }, { lang: "en" });
  await api(env, "/api/request", { id: 60 }, { query: "midnight city" });
  sent.length = 0;

  await sendWebhook(env, {
    channel_post: { message_id: 1, chat: { id: -1001, type: "channel" }, audio: { file_id: "F", file_unique_id: "U", title: "Midnight City", performer: "M83", duration: 240 } },
  });
  const notice = sent.find(item => item.payload.chat_id === 60);
  assert.match(notice.payload.text, /^🎵 Your request “midnight city” is done: “M83 — Midnight City”/);
  assert.equal(notice.payload.reply_markup.inline_keyboard[0][0].text, "Open Mini App");
});

it("track lookup by id keeps the requested order and skips unknown ids", async t => {
  const { db, env } = setup(t);
  addTracks(db, 5);
  const result = await api(env, "/api/tracks", { id: 70 }, { ids: [4, 2, 999, 4, "x", 1] });
  assert.deepEqual(result.body.tracks.map(track => track.id), [4, 2, 1]);
  assert.deepEqual((await api(env, "/api/tracks", { id: 70 }, { ids: [] })).body.tracks, []);
});

it("the invoice title, label and conflict message follow the user's language", async t => {
  const invoices = [];
  const { db, env } = setup(t, {}, async (method, payload) => {
    if (method === "createInvoiceLink") { invoices.push(payload); return "https://t.me/$invoice"; }
    return {};
  });
  const created = await api(env, "/api/create-invoice", { id: 80, language_code: "uz" }, { plan: "pro" });
  assert.equal(created.status, 200);
  assert.equal(invoices[0].prices[0].label, "PRO / 30 kun");
  assert.equal(invoices[0].title, "VKMUSICX PRO");

  giveSubscription(db, 81, "premium");
  const conflict = await api(env, "/api/create-invoice", { id: 81, language_code: "en" }, { plan: "pro" });
  assert.equal(conflict.status, 409);
  assert.match(conflict.body.error, /already have an active PREMIUM subscription until/);
});
