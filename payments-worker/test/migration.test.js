// Обновление существующей боевой базы: новая schema.sql должна лишь ДОБАВЛЯТЬ таблицы
// и не трогать ни заказы, ни платежи, ни подписки, ни уже накопленную музыку.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../worker.js";
import { BOT_TOKEN, signedInitData, post } from "./helpers/telegram.js";

let createD1 = null;
try { ({ createD1 } = await import("./helpers/d1.js")); } catch { console.warn("node:sqlite недоступен — тесты пропущены"); }
const it = createD1 ? test : test.skip;

const read = name => readFileSync(new URL(name, import.meta.url), "utf8");
const CURRENT = read("../schema.sql");
const V1_STARS = read("./fixtures/schema.v1-stars.sql");   // база только с оплатой Stars (до музыки)
const V2_MUSIC = read("./fixtures/schema.v2-music.sql");   // база после первого обновления (музыка)
const now = Math.floor(Date.now() / 1000);

function seedStars(db) {
  const s = db.sqlite;
  s.prepare("INSERT INTO orders (order_id, tg_user_id, plan, amount, currency, status, invoice_url, created_at, updated_at) VALUES ('ord1','42','premium',299,'XTR','paid','https://t.me/$x',?,?)").run(now - 100, now - 90);
  s.prepare("INSERT INTO orders (order_id, tg_user_id, plan, amount, currency, status, created_at, updated_at) VALUES ('ord2','43','pro',99,'XTR','pending',?,?)").run(now - 50, now - 50);
  s.prepare("INSERT INTO payments (charge_id, order_id, tg_user_id, plan, amount, currency, paid_at, subscription_expires_at, update_id) VALUES ('ch1','ord1','42','premium',299,'XTR',?,?,11)").run(now - 90, now + 20 * 86_400);
  s.prepare("INSERT INTO subscriptions (tg_user_id, plan, status, expires_at, auto_renew, subscription_charge_id, last_charge_id, updated_at) VALUES ('42','premium','active',?,1,'ch1','ch1',?)").run(now + 20 * 86_400, now - 90);
  s.prepare("INSERT INTO subscriptions (tg_user_id, plan, status, expires_at, auto_renew, subscription_charge_id, last_charge_id, updated_at) VALUES ('44','pro','expired',?,0,'ch0','ch0',?)").run(now - 86_400, now - 86_400);
  s.prepare("INSERT INTO webhook_updates (update_id, processed_at) VALUES (11, ?)").run(now - 90);
}

const dump = (db, table, key) => db.sqlite.prepare(`SELECT * FROM ${table} ORDER BY ${key}`).all();

it("база v1 (только Stars): после обновления все заказы, платежи и подписки на месте и работают", async () => {
  const db = createD1({ schema: false });
  db.sqlite.exec(V1_STARS);
  seedStars(db);
  const before = Object.fromEntries([["orders", "order_id"], ["payments", "charge_id"], ["subscriptions", "tg_user_id"], ["webhook_updates", "update_id"]].map(([table, key]) => [table, dump(db, table, key)]));

  db.sqlite.exec(CURRENT);
  db.sqlite.exec(CURRENT); // повторное применение безопасно

  for (const [table, key] of [["orders", "order_id"], ["payments", "charge_id"], ["subscriptions", "tg_user_id"], ["webhook_updates", "update_id"]]) {
    assert.deepEqual(dump(db, table, key), before[table], `${table} не изменилась`);
  }
  for (const name of ["tracks", "track_covers", "favorites", "playlists", "playlist_tracks", "user_settings", "play_log", "music_requests", "audio_submissions"]) {
    assert.ok(db.sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name), `таблица ${name} создана`);
  }

  // Платная подписка продолжает работать с новым кодом.
  const env = { DB: db, BOT_TOKEN };
  const response = await worker.fetch(post("/api/me", { initData: await signedInitData({ id: 42 }) }), env);
  const me = await response.json();
  assert.equal(me.plan, "premium");
  assert.equal(me.active, true);
  assert.equal(me.limits.downloads, true);
  const expired = await (await worker.fetch(post("/api/me", { initData: await signedInitData({ id: 44 }) }), env)).json();
  assert.equal(expired.plan, "free");
});

it("база v2 (после музыкального обновления): треки и запросы сохраняются", () => {
  const db = createD1({ schema: false });
  db.sqlite.exec(V2_MUSIC);
  seedStars(db);
  db.sqlite.prepare("INSERT INTO tracks (file_unique_id, file_id, title, performer, duration, search_text, added_at) VALUES ('u1','f1','Believer','Imagine Dragons',204,'imagine dragons believer',?)").run(now);
  db.sqlite.prepare("INSERT INTO music_requests (tg_user_id, query, norm_query, status, created_at) VALUES ('42','x','x','open',?)").run(now);
  const tracks = dump(db, "tracks", "id");
  const requests = dump(db, "music_requests", "id");
  db.sqlite.exec(CURRENT);
  assert.deepEqual(dump(db, "tracks", "id"), tracks);
  assert.deepEqual(dump(db, "music_requests", "id"), requests);
  assert.equal(dump(db, "orders", "order_id").length, 2);
});

it("schema.sql не содержит разрушительных команд (DROP, DELETE, TRUNCATE, ALTER … DROP/RENAME)", () => {
  const code = CURRENT.split("\n").filter(line => !line.trim().startsWith("--")).join("\n");
  assert.doesNotMatch(code, /\bDROP\s+(TABLE|INDEX|COLUMN)\b/i);
  assert.doesNotMatch(code, /\bDELETE\s+FROM\b/i);
  assert.doesNotMatch(code, /\bTRUNCATE\b/i);
  assert.doesNotMatch(code, /\bALTER\s+TABLE\b/i);
  assert.doesNotMatch(code, /\bUPDATE\s+\w+\s+SET\b/i);
  // Каждое создание — только «IF NOT EXISTS».
  for (const match of code.matchAll(/CREATE\s+(?:UNIQUE\s+)?(TABLE|INDEX)\s+(?!IF NOT EXISTS)/gi)) assert.fail(`CREATE ${match[1]} без IF NOT EXISTS`);
});

it("описания платёжных таблиц в новой схеме побайтно совпадают с боевой (orders, payments, subscriptions, webhook_updates)", () => {
  const block = (sql, table) => new RegExp(`CREATE TABLE IF NOT EXISTS ${table} \\([\\s\\S]*?\\n\\);`).exec(sql)?.[0];
  for (const table of ["orders", "payments", "subscriptions", "webhook_updates"]) {
    assert.ok(block(V1_STARS, table), `${table} есть в боевой схеме`);
    assert.equal(block(CURRENT, table), block(V1_STARS, table), `${table} не изменилась`);
  }
});
