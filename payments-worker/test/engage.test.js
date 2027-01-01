// Вовлечение: вкусы, «Для вас» для новичка, уведомления бота (выключены по умолчанию), отписка, удержание.
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";
import { createD1 } from "./helpers/d1.js";
import { BOT_TOKEN, signedInitData, post, installFakeTelegram, webhookSecret } from "./helpers/telegram.js";
import { installEmptyOpenCatalogs } from "./helpers/open-catalogs.js";
import { cleanTasteTags } from "../engage.js";
import { dayNumber } from "../stats.js";

test.beforeEach(t => installEmptyOpenCatalogs(t));

const NOW = Date.UTC(2027, 0, 3, 11, 0, 0); // воскресенье, 11:00 UTC
const sec = NOW / 1000;

function setup(extra = {}) {
  const db = createD1();
  const add = db.sqlite.prepare("INSERT INTO tracks (file_unique_id, file_id, title, performer, duration, file_size, mime_type, search_text, added_at) VALUES (?, ?, ?, ?, 100, 10, 'audio/mpeg', ?, ?)");
  add.run("u1", "F1", "Rock One", "Band A", "rock one", sec - 100);
  add.run("u2", "F2", "Jazz One", "Band B", "jazz one", sec - 200);
  db.sqlite.prepare("INSERT INTO track_tags (track_id, tag) VALUES (1, 'rock'), (2, 'jazz')").run();
  const env = { DB: db, BOT_TOKEN, MINI_APP_URL: "https://app.test", NOTIFY_ENABLED: "1", ...extra };
  const call = async (id, path, body = {}) => {
    const res = await worker.fetch(post(path, { initData: await signedInitData({ id, first_name: `U${id}` }), ...body }), env);
    return { status: res.status, body: await res.json() };
  };
  return { db, env, call };
}

test("вкусы: только известные жанры, максимум 6", () => {
  assert.deepEqual(cleanTasteTags(["rock", "rock", "xxx", "jazz"]), ["rock", "jazz"]);
  assert.equal(cleanTasteTags(["pop", "rock", "hiphop", "electronic", "classical", "folk", "jazz"]).length, 6);
});

test("онбординг: вкусы сохраняются, «Для вас» у новичка берёт выбранные жанры", async () => {
  const { call } = setup();
  assert.deepEqual((await call(7, "/api/prefs")).body, { tags: [], onboarded: false, notify: true });
  assert.equal((await call(7, "/api/discover", { section: "forYou" })).body.personal, false);
  const saved = (await call(7, "/api/prefs", { set: true, tags: ["jazz", "bad"], onboarded: true })).body;
  assert.deepEqual(saved, { tags: ["jazz"], onboarded: true, notify: true });
  const mix = (await call(7, "/api/discover", { section: "forYou" })).body;
  assert.equal(mix.personal, true);
  assert.deepEqual(mix.tracks.map(x => x.title), ["Jazz One"]);
});

test("уведомления: по умолчанию выключены", async t => {
  const { env } = setup({ NOTIFY_ENABLED: undefined });
  const tg = installFakeTelegram(); t.after(() => tg.restore());
  const E = (await import("../engage.js")).createEngage({ telegramApi: async () => { throw new Error("no"); }, getUserLang: async () => "ru", botText: (l, k) => k });
  assert.deepEqual(await E.runNotifications(env, new Date(NOW)), { skipped: true });
});

test("уведомления: конец Premium — один раз, только покупателям пакетов; итоги недели — по воскресеньям, один раз в неделю", async t => {
  const { db, env } = setup({ NOTIFY_BATCH: "10" });
  const tg = installFakeTelegram({ handler: async () => ({ message_id: 1 }) });
  t.after(() => tg.restore());
  const run = () => worker.scheduled({}, env, { waitUntil: p => p });
  // покупатель пакета, Premium кончается через день
  db.sqlite.prepare("INSERT INTO bonus_premium (tg_user_id, expires_at) VALUES ('10', ?), ('11', ?)").run(sec + 86400, sec + 86400);
  db.sqlite.prepare("INSERT INTO pack_payments (charge_id, order_id, tg_user_id, days, amount, paid_at) VALUES ('c1', 'o1', '10', 7, 15, ?)").run(sec - 1000);
  // активный слушатель: 10 минут за неделю
  db.sqlite.prepare("INSERT INTO app_users (tg_user_id, first_name, username, first_seen, last_seen) VALUES ('12', 'X', '', ?, ?)").run(sec - 1e6, sec - 100);
  db.sqlite.prepare("INSERT INTO listen_events (tg_user_id, track_id, played_at, seconds) VALUES ('12', 1, ?, 600)").run(sec - 3600);
  const E = (await import("../engage.js")).createEngage({
    telegramApi: async (e, method, body) => { tg.calls.push({ method, body }); return {}; },
    getUserLang: async () => "ru", botText: (await import("../texts.js")).botText,
  });
  const first = await E.runNotifications(env, new Date(NOW));
  assert.deepEqual(first, { expiry: 1, weekly: 1 });
  const second = await E.runNotifications(env, new Date(NOW + 1800_000));
  assert.deepEqual(second, { expiry: 0, weekly: 0 }, "повторно не шлём");
  const sent = tg.calls.filter(c => c.method === "sendMessage").map(c => String(c.body.chat_id));
  assert.deepEqual(sent.sort(), ["10", "12"], "пользователь 11 (не покупал пакет) не получает");
  // не воскресенье — итогов нет
  const monday = await E.runNotifications(env, new Date(NOW + 86400_000));
  assert.equal(monday.weekly, 0);
  void run;
});

test("заблокировавший бота автоматически отписывается; /stop и /notify переключают", async t => {
  const { db, env } = setup();
  db.sqlite.prepare("INSERT INTO app_users (tg_user_id, first_name, username, first_seen, last_seen) VALUES ('12', 'X', '', ?, ?)").run(sec - 1e6, sec - 100);
  db.sqlite.prepare("INSERT INTO listen_events (tg_user_id, track_id, played_at, seconds) VALUES ('12', 1, ?, 600)").run(sec - 3600);
  const E = (await import("../engage.js")).createEngage({
    telegramApi: async () => { throw new Error("Forbidden: bot was blocked by the user"); },
    getUserLang: async () => "ru", botText: (await import("../texts.js")).botText,
  });
  assert.deepEqual(await E.runNotifications(env, new Date(NOW)), { expiry: 0, weekly: 0 });
  assert.equal(db.sqlite.prepare("SELECT notify FROM user_prefs WHERE tg_user_id = '12'").get().notify, 0);

  const tg = installFakeTelegram({ handler: async () => ({ message_id: 1 }) });
  t.after(() => tg.restore());
  const hook = async text => worker.fetch(post("/telegram/webhook", { update_id: Math.floor(Math.random() * 1e9), message: { message_id: 1, chat: { id: 20, type: "private" }, from: { id: 20, first_name: "U" }, text } }, { "X-Telegram-Bot-Api-Secret-Token": await webhookSecret() }), env);
  await hook("/stop");
  assert.equal(db.sqlite.prepare("SELECT notify FROM user_prefs WHERE tg_user_id = '20'").get().notify, 0);
  await hook("/notify");
  assert.equal(db.sqlite.prepare("SELECT notify FROM user_prefs WHERE tg_user_id = '20'").get().notify, 1);
});

test("удержание D1/D7/D30 считается по дню первого входа", async () => {
  const { db, call } = setup({ ADMIN_IDS: "5" });
  const today = dayNumber();
  const addUser = db.sqlite.prepare("INSERT INTO app_users (tg_user_id, first_name, username, first_seen, last_seen) VALUES (?, 'U', '', ?, ?)");
  const act = db.sqlite.prepare("INSERT OR IGNORE INTO user_activity (day, tg_user_id) VALUES (?, ?)");
  const first = (today - 5) * 86400 + 100;
  addUser.run("a", first, first); addUser.run("b", first, first);
  act.run(today - 5, "a"); act.run(today - 4, "a"); // a вернулся на следующий день
  act.run(today - 5, "b");
  const r = (await call(5, "/api/admin/trends")).body.retention;
  assert.equal(r.d1.n >= 2, true);
  assert.equal(r.d1.kept >= 1, true);
  assert.equal(r.d7.rate === null || typeof r.d7.rate === "number", true);
});
