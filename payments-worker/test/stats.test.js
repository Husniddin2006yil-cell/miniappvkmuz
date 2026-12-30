import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";
import { createD1 } from "./helpers/d1.js";
import { BOT_TOKEN, signedInitData, post } from "./helpers/telegram.js";
import { installEmptyOpenCatalogs } from "./helpers/open-catalogs.js";
import { dayNumber } from "../stats.js";

test.beforeEach(t => installEmptyOpenCatalogs(t));

function setup() {
  const db = createD1();
  db.sqlite.prepare("INSERT INTO tracks (file_unique_id, file_id, title, performer, duration, file_size, mime_type, search_text, added_at) VALUES ('u1', 'f1', 'Sevgi', 'Ali', 200, 1, 'audio/mpeg', 'ali sevgi', 10)").run();
  const env = { DB: db, BOT_TOKEN, MINI_APP_URL: "https://app.test", ADMIN_IDS: "5" };
  const call = async (id, path, body = {}) => {
    const res = await worker.fetch(post(path, { initData: await signedInitData({ id, first_name: `U${id}` }), ...body }), env);
    return { status: res.status, body: await res.json() };
  };
  return { db, env, call };
}

test("вход в приложение пишется в «активность», админ видит график; обычный пользователь — нет", async () => {
  const { call } = setup();
  await call(9, "/api/me");
  await call(9, "/api/me");
  await call(8, "/api/me");
  assert.equal((await call(9, "/api/admin/trends")).status, 403);
  const trends = (await call(5, "/api/admin/trends")).body;
  assert.equal(trends.series.length, 14);
  assert.equal(trends.series.at(-1).active, 2, "два разных человека, повторный вход не удваивает");
});

test("события воронки и пропущенные запросы считаются; чужие события игнорируются", async () => {
  const { call } = setup();
  await call(9, "/api/track", { event: "premium_sheet" });
  await call(9, "/api/track", { event: "premium_sheet" });
  await call(9, "/api/track", { event: "premium_plan_click" });
  assert.equal((await call(9, "/api/track", { event: "drop table" })).body.ok, false);
  await call(9, "/api/track", { event: "search_miss", query: "  Rayhon   Yangi  " });
  await call(8, "/api/track", { event: "search_miss", query: "rayhon yangi" });
  assert.equal((await call(8, "/api/track", { event: "search_miss", query: "a" })).body.ok, false);
  const { funnel, missed } = (await call(5, "/api/admin/trends")).body;
  assert.equal(funnel.premiumSheet, 2);
  assert.equal(funnel.planClick, 1);
  assert.deepEqual(missed, [{ query: "rayhon yangi", count: 2 }]);
});

test("топ треков и исполнителей считается по прослушиваниям за 7 дней", async () => {
  const { call, db } = setup();
  const now = Math.floor(Date.now() / 1000);
  const ins = db.sqlite.prepare("INSERT INTO listen_events (tg_user_id, track_id, played_at, seconds) VALUES ('9', 1, ?, 10)");
  ins.run(now - 100); ins.run(now - 200);
  db.sqlite.prepare("INSERT INTO listen_events (tg_user_id, track_id, played_at, seconds) VALUES ('9', 1, ?, 10)").run(now - 20 * 86_400);
  const trends = (await call(5, "/api/admin/trends")).body;
  assert.equal(trends.topTracks[0].plays, 2);
  assert.equal(trends.topArtists[0].name, "Ali");
});

test("серия дней: 7 дней подряд → забрать 2 дня Premium один раз; пропуск дня обнуляет", async () => {
  const { call, db } = setup();
  const today = dayNumber();
  const ins = db.sqlite.prepare("INSERT OR IGNORE INTO user_activity (day, tg_user_id) VALUES (?, '9')");
  for (let i = 1; i <= 6; i++) ins.run(today - i);
  const family = (await call(9, "/api/family")).body;
  assert.equal(family.streak.current, 6, "вчерашняя серия жива, пока не закончился сегодняшний день");
  await call(9, "/api/me");
  let streak = (await call(9, "/api/family")).body.streak;
  assert.equal(streak.current, 7);
  assert.equal(streak.canClaim, true);
  const claim = (await call(9, "/api/streak/claim")).body;
  assert.equal(claim.granted, true);
  assert.equal(claim.days, 2);
  assert.ok(claim.bonusUntil > Date.now() / 1000);
  assert.equal((await call(9, "/api/streak/claim")).body.granted, false, "повторно нельзя");
  streak = (await call(9, "/api/family")).body.streak;
  assert.equal(streak.canClaim, false);

  // Пропущенный день: серия начинается заново.
  const other = db.sqlite.prepare("INSERT OR IGNORE INTO user_activity (day, tg_user_id) VALUES (?, '7')");
  other.run(today - 3); other.run(today - 2);
  await call(7, "/api/me");
  assert.equal((await call(7, "/api/family")).body.streak.current, 1);
});
