import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";
import { parseTags, TAGS } from "../discover.js";
import { BOT_TOKEN, signedInitData, post } from "./helpers/telegram.js";
import { createD1 } from "./helpers/d1.js";

const ALICE = { id: 1001, first_name: "Alice" };
const BOB = { id: 1002, first_name: "Bob" };
const ADMIN = { id: 777, first_name: "Admin" };
const DAY = 86_400;
const now = () => Math.floor(Date.now() / 1000);

function setup() {
  const db = createD1();
  const env = { DB: db, BOT_TOKEN, MINI_APP_URL: "https://app.test", ADMIN_IDS: "777" };
  // 1-3 Band A, 4 Band B, 5 Band C, 6 Band D, 7 Band E (в порядке добавления)
  const rows = [["A1", "Band A"], ["A2", "Band A"], ["A3", "Band A"], ["B1", "Band B"], ["C1", "Band C"], ["D1", "Band D"], ["E1", "Band E"]];
  rows.forEach(([title, performer], i) => {
    db.sqlite.prepare("INSERT INTO tracks (file_unique_id, file_id, title, performer, duration, file_size, mime_type, search_text, added_at) VALUES (?, ?, ?, ?, 100, 10, 'audio/mpeg', ?, ?)")
      .run(`u${i}`, `F${i}`, title, performer, title.toLowerCase(), 1000 + i);
  });
  const listen = (user, track, times = 1, ago = 0) => {
    for (let i = 0; i < times; i++) db.sqlite.prepare("INSERT INTO listen_events (tg_user_id, track_id, played_at, seconds) VALUES (?, ?, ?, 30)").run(String(user), track, now() - ago - i);
  };
  const tag = (track, t) => db.sqlite.prepare("INSERT INTO track_tags (track_id, tag) VALUES (?, ?)").run(track, t);
  return { db, env, listen, tag };
}
async function api(env, path, user, body = {}) {
  const r = await worker.fetch(post(path, { initData: await signedInitData(user), ...body }), env);
  return { status: r.status, body: await r.json() };
}
const ids = res => res.body.tracks.map(t => t.id);

test("хэштеги подписи → жанры/настроения (только из списка)", () => {
  assert.deepEqual(parseTags("Новая песня #Pop #chill #HipHop #spam #rap"), ["pop", "chill", "hiphop"]);
  assert.deepEqual(parseTags(""), []);
  assert.deepEqual(parseTags(undefined), []);
  assert.ok(TAGS.includes("chill"));
});

test("«Сделано для вас»: без истории — топ недели; с историей — любимый исполнитель, слушатели «как вы» и теги", async () => {
  const { env, listen, tag } = setup();
  listen(1002, 4, 3); // Bob любит B1 и ещё E1 (E1 станет рекомендацией для Alice через общий трек B1)
  listen(1002, 7, 2);
  const cold = await api(env, "/api/discover", ALICE, { section: "forYou" });
  assert.equal(cold.body.personal, false);
  assert.deepEqual(ids(cold), [4, 7], "новичку — популярное за неделю");

  listen(1001, 1, 3); // Alice: Band A
  listen(1001, 2, 1);
  listen(1001, 4, 1); // слушала B1 → слушатели «как вы» (Bob) слушают ещё E1
  tag(1, "chill"); tag(6, "chill");
  const rec = await api(env, "/api/discover", ALICE, { section: "forYou" });
  assert.equal(rec.body.personal, true);
  const list = ids(rec);
  assert.equal(list[0], 3, "непрослушанный трек любимого исполнителя — первым");
  assert.ok(list.includes(7), "из слушателей, как вы");
  assert.ok(list.includes(6), "по общему настроению chill");
  assert.ok(!list.includes(5), "C1 никак не связан");
  assert.ok(!list.includes(1), "трек, который слушали много раз, не рекомендуется заново");
});

test("топ недели: по числу слушателей, старше 7 дней не учитывается", async () => {
  const { env, listen } = setup();
  listen(1001, 1); listen(1002, 1); // 2 слушателя
  listen(1001, 2, 5); // 1 слушатель, много прослушиваний
  listen(1001, 3, 4, 8 * DAY); // старое
  const top = await api(env, "/api/discover", ALICE, { section: "top" });
  assert.deepEqual(ids(top), [1, 2]);
});

test("новинки: по дате добавления; жанры и подборка по тегу", async () => {
  const { env, tag } = setup();
  const fresh = await api(env, "/api/discover", ALICE, { section: "new" });
  assert.deepEqual(ids(fresh).slice(0, 3), [7, 6, 5]);
  tag(1, "pop"); tag(2, "pop"); tag(3, "rock");
  const genres = await api(env, "/api/discover", ALICE, { section: "genres" });
  assert.deepEqual(genres.body.tags, [{ tag: "pop", count: 2 }, { tag: "rock", count: 1 }]);
  assert.deepEqual(ids(await api(env, "/api/discover", ALICE, { section: "tag", tag: "pop" })).sort(), [1, 2]);
  assert.deepEqual((await api(env, "/api/discover", ALICE, { section: "tag", tag: "evil'; DROP" })).body.tracks, []);
  assert.deepEqual((await api(env, "/api/discover", ALICE, { section: "unknown" })).body.tracks, []);
  assert.equal((await api(env, "/api/discover", { id: 1 }, {})).status, 200);
});

test("теги ставит только администратор, неизвестные теги отбрасываются", async () => {
  const { env, db } = setup();
  assert.equal((await api(env, "/api/admin/tags", ALICE, { trackId: 1, tags: ["pop"] })).status, 403);
  const ok = await api(env, "/api/admin/tags", ADMIN, { trackId: 1, tags: ["pop", "chill", "bogus"] });
  assert.deepEqual(ok.body.tags, ["pop", "chill"]);
  assert.deepEqual((await api(env, "/api/admin/tags", ADMIN, { trackId: 1, get: true })).body.tags, ["chill", "pop"]);
  await api(env, "/api/admin/tags", ADMIN, { trackId: 1, tags: ["rock"] });
  assert.deepEqual(db.sqlite.prepare("SELECT tag FROM track_tags WHERE track_id = 1").all().map(r => r.tag), ["rock"]);
  assert.equal((await api(env, "/api/admin/tags", ADMIN, { trackId: 999, tags: ["pop"] })).body.ok, false);
});
