// «Мой год»: итоги, процентиль, картинка (JPEG) для сторис.
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";
import { recapYear, yearRange, mergeArtists } from "../recap.js";
import { cleanTrackText } from "../worker.js";
import { BOT_TOKEN, signedInitData, post, installFakeTelegram } from "./helpers/telegram.js";

let createD1 = null;
try { ({ createD1 } = await import("./helpers/d1.js")); } catch { console.warn("node:sqlite недоступен"); }
const it = createD1 ? test : test.skip;
const ALICE = { id: 1001, first_name: "Alice" };

function setup(t) {
  const db = createD1();
  const env = { DB: db, BOT_TOKEN, MINI_APP_URL: "https://app.test" };
  const tg = installFakeTelegram();
  t.after(() => tg.restore());
  const add = db.sqlite.prepare("INSERT INTO tracks (file_unique_id, file_id, title, performer, duration, file_size, mime_type, search_text, added_at) VALUES (?, ?, ?, ?, 100, 10, 'audio/mpeg', ?, 1)");
  add.run("u1", "F1", "Song 1", "Band A", "song 1");
  add.run("u2", "F2", "Song 2", "Band A", "song 2");
  add.run("u3", "F3", "Song 3", "Band B", "song 3");
  return { db, env };
}
async function api(env, path, user, body = {}) {
  const r = await worker.fetch(post(path, { initData: await signedInitData(user), ...body }), env);
  return { status: r.status, body: await r.json() };
}
function listen(db, user, track, at, seconds) {
  db.sqlite.prepare("INSERT INTO listen_events (tg_user_id, track_id, played_at, seconds) VALUES (?, ?, ?, ?)").run(String(user), track, at, seconds);
}

it("год: до конца января показываем прошлый", () => {
  assert.equal(recapYear(Date.UTC(2026, 11, 31) / 1000), 2026);
  assert.equal(recapYear(Date.UTC(2027, 0, 5) / 1000), 2026);
  assert.equal(recapYear(Date.UTC(2027, 1, 1) / 1000), 2027);
  assert.deepEqual(yearRange(2026), [Date.UTC(2026, 0, 1) / 1000, Date.UTC(2027, 0, 1) / 1000]);
});

it("итоги: мало прослушиваний — не готово; потом топы, минуты и дни", async t => {
  const { db, env } = setup(t);
  const [from] = yearRange(recapYear());
  assert.equal((await api(env, "/api/year", ALICE)).body.ready, false);
  const base = from + 100 * 86_400 + 22 * 3600; // 22:00 UTC
  for (let i = 0; i < 4; i++) listen(db, 1001, 1, base + i * 60, 180);
  for (let i = 0; i < 2; i++) listen(db, 1001, 2, base + 86_400 + i * 60, 120);
  listen(db, 1001, 3, base + 2 * 86_400, 60);
  const r = (await api(env, "/api/year", ALICE)).body;
  assert.equal(r.ready, true);
  assert.equal(r.plays, 7);
  assert.equal(r.seconds, 4 * 180 + 2 * 120 + 60);
  assert.equal(r.minutes, 17);
  assert.equal(r.activeDays, 3);
  assert.equal(r.topTracks[0].title, "Song 1");
  assert.equal(r.topTracks[0].plays, 4);
  assert.equal(r.topArtists[0].name, "Band A");
  assert.equal(r.topArtists[0].plays, 6);
  assert.equal(r.hoursUtc[22], 7);
  assert.equal(r.topPercent, null, "мало людей — процентиль не показываем");
});

it("процентиль: считается среди активных пользователей", async t => {
  const { db, env } = setup(t);
  const [from] = yearRange(recapYear());
  const at = from + 10 * 86_400;
  for (let u = 2000; u < 2040; u++) for (let i = 0; i < 3; i++) listen(db, u, 1, at + i, (u - 1999) * 10); // 10..400 сек на трек
  for (let i = 0; i < 3; i++) listen(db, 1001, 1, at + i, 1000); // больше всех
  const r = (await api(env, "/api/year", ALICE)).body;
  assert.ok(r.topPercent >= 1 && r.topPercent <= 3, `top ${r.topPercent}`);
  const low = (await api(env, "/api/year", { id: 2000, first_name: "L" })).body;
  assert.ok(low.topPercent >= 90, `low ${low.topPercent}`);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) n FROM recap_cache").get().n, 1, "пороги кешируются");
});

it("картинка (JPEG) для сторис: сохраняется, отдаётся по случайной ссылке, мусор отклоняется", async t => {
  const { env } = setup(t);
  const png = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]).toString("base64");
  const bad = await api(env, "/api/year/image", ALICE, { png: Buffer.from("not a jpeg at all").toString("base64") });
  assert.equal(bad.status, 400);
  assert.equal((await api(env, "/api/year/image", ALICE, { png: "data:image/jpeg;base64," + "A".repeat(1_000_000) })).status, 400);
  const ok = await api(env, "/api/year/image", ALICE, { png: `data:image/jpeg;base64,${png}` });
  assert.equal(ok.status, 200);
  assert.match(ok.body.url, /\/year-card\/[0-9a-f]{24}\.jpg$/);
  const path = new URL(ok.body.url).pathname;
  const res = await worker.fetch(new Request(`https://w.test${path}`), env);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Content-Type"), "image/jpeg");
  assert.equal(Buffer.from(await res.arrayBuffer()).toString("base64"), png);
  assert.equal((await worker.fetch(new Request("https://w.test/year-card/zzzzzzzzzzzzzzzzzzzzzzzz.jpg"), env)).status, 404);
  assert.equal((await worker.fetch(new Request("https://w.test/year-card/0123456789abcdef01234567.jpg"), env)).status, 404);
});

it("цена PREMIUM 199, но продление старой подписки по 299 принимается", async t => {
  const { db, env } = setup(t);
  const now = Math.floor(Date.now() / 1000);
  db.sqlite.prepare("INSERT INTO orders (order_id, tg_user_id, plan, amount, currency, status, invoice_url, created_at, updated_at) VALUES ('old1', '1001', 'premium', 299, 'XTR', 'paid', 'u', ?, ?)").run(now - 40 * 86_400, now - 40 * 86_400);
  db.sqlite.prepare("INSERT INTO subscriptions (tg_user_id, plan, status, expires_at, auto_renew, subscription_charge_id, last_charge_id, updated_at) VALUES ('1001', 'premium', 'active', ?, 1, 'c0', 'c0', ?)").run(now + 1000, now - 40 * 86_400);
  const { webhookSecret } = await import("./helpers/telegram.js");
  const hook = await worker.fetch(post("/telegram/webhook", { update_id: 7777, message: { from: ALICE, chat: { id: 1001, type: "private" }, successful_payment: { currency: "XTR", total_amount: 299, invoice_payload: "old1", telegram_payment_charge_id: "renew-1", is_recurring: true, is_first_recurring: false, subscription_expiration_date: now + 31 * 86_400 } } }, { "X-Telegram-Bot-Api-Secret-Token": await webhookSecret() }), env);
  assert.equal(hook.status, 200);
  assert.equal(db.sqlite.prepare("SELECT amount FROM payments WHERE charge_id = 'renew-1'").get().amount, 299);
  const me = (await api(env, "/api/me", ALICE)).body;
  assert.equal(me.packs[30].stars, 199);
});

it("исполнитель-ссылка на канал не попадает в топ артистов", async t => {
  const { db, env } = setup(t);
  db.sqlite.prepare("INSERT INTO tracks (file_unique_id, file_id, title, performer, duration, file_size, mime_type, search_text, added_at) VALUES ('u9', 'F9', 'Chan track', 't.me/MarsMusic_N1', 100, 10, 'audio/mpeg', 'chan track', 1)").run();
  const [from] = yearRange(recapYear());
  const at = from + 5 * 86_400;
  for (let i = 0; i < 9; i++) listen(db, 1001, 4, at + i, 60);
  for (let i = 0; i < 3; i++) listen(db, 1001, 1, at + 100 + i, 60);
  const r = (await api(env, "/api/year", ALICE)).body;
  assert.equal(r.topArtists[0].name, "Band A");
  assert.ok(r.topArtists.every(a => !/t\.me|@/i.test(a.name)));
  assert.ok(r.topTracks.every(x => !/t\.me/i.test(x.performer)));
  const stats = (await api(env, "/api/stats", ALICE)).body;
  assert.equal(stats.topArtist.name, "Band A");
  assert.deepEqual(mergeArtists([{ name: "@chan", n: 5 }, { name: "A (t.me/x)", n: 2 }, { name: "A", n: 1 }], cleanTrackText), [{ name: "A", plays: 3 }]);
});
