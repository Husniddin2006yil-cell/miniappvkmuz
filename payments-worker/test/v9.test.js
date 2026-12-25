import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";
import { createD1 } from "./helpers/d1.js";
import { BOT_TOKEN, signedInitData, post } from "./helpers/telegram.js";
import { installEmptyOpenCatalogs } from "./helpers/open-catalogs.js";

test.beforeEach(t => installEmptyOpenCatalogs(t));

function setup() {
  const db = createD1();
  const ins = db.sqlite.prepare("INSERT INTO tracks (file_unique_id, file_id, title, performer, duration, file_size, mime_type, search_text, added_at) VALUES (?, ?, ?, ?, 200, 1, 'audio/mpeg', ?, ?)");
  ins.run("u1", "f1", "Sevgi", "Ali", "ali sevgi", 10);
  ins.run("u2", "f2", "Boshqa", "Vali", "vali boshqa", 20);
  const env = { DB: db, BOT_TOKEN, MINI_APP_URL: "https://app.test", ADMIN_IDS: "5" };
  const call = async (id, path, body = {}) => {
    const res = await worker.fetch(post(path, { initData: await signedInitData({ id, first_name: `U${id}` }), ...body }), env);
    return { status: res.status, body: await res.json() };
  };
  return { db, env, call };
}

test("админ: скрыть трек — он пропадает из поиска, списков и воспроизведения; вернуть — появляется", async () => {
  const { call } = setup();
  assert.equal((await call(9, "/api/search", { query: "sevgi" })).body.tracks.length, 1);
  assert.equal((await call(9, "/api/admin/track", { trackId: 1, action: "hide" })).status, 403, "обычный пользователь не может");
  const hide = await call(5, "/api/admin/track", { trackId: 1, action: "hide" });
  assert.equal(hide.status, 200);
  assert.equal(hide.body.track.hidden, true);
  assert.equal((await call(9, "/api/search", { query: "sevgi" })).body.tracks.length, 0);
  assert.equal((await call(9, "/api/tracks", { ids: [1, 2] })).body.tracks.length, 1);
  assert.equal((await call(9, "/api/play", { trackId: 1 })).status, 404);
  await call(5, "/api/admin/track", { trackId: 1, action: "show" });
  assert.equal((await call(9, "/api/search", { query: "sevgi" })).body.tracks.length, 1);
});

test("админ: правка названия и исполнителя обновляет и поиск", async () => {
  const { call } = setup();
  assert.equal((await call(9, "/api/admin/track", { trackId: 1, action: "update", title: "x", performer: "y" })).status, 403);
  const upd = await call(5, "/api/admin/track", { trackId: 1, action: "update", title: "Yangi nom t.me/Kanal", performer: "Ijrochi" });
  assert.equal(upd.body.track.title, "Yangi nom");
  assert.equal((await call(9, "/api/search", { query: "yangi ijrochi" })).body.tracks[0].title, "Yangi nom");
  assert.equal((await call(9, "/api/search", { query: "sevgi" })).body.tracks.length, 0);
  assert.equal((await call(5, "/api/admin/track", { trackId: 1, action: "update", title: "   " })).status, 400);
});

test("админ: Premium в подарок только известному пользователю и только админом", async () => {
  const { call } = setup();
  await call(77, "/api/me");
  assert.equal((await call(9, "/api/admin/grant", { userId: "77", days: 30 })).status, 403);
  assert.equal((await call(5, "/api/admin/grant", { userId: "999999", days: 30 })).status, 404);
  assert.equal((await call(5, "/api/admin/grant", { userId: "77", days: 0 })).status, 400);
  assert.equal((await call(5, "/api/admin/grant", { userId: "77", days: 400 })).status, 400);
  const ok = await call(5, "/api/admin/grant", { userId: "77", days: 30 });
  assert.equal(ok.status, 200);
  const me = await call(77, "/api/me");
  assert.equal(me.body.plan, "premium");
  const again = await call(5, "/api/admin/grant", { userId: "77", days: 30 });
  assert.ok(again.body.until > ok.body.until, "повторный подарок продлевает срок");
});

test("админ: запросы пользователей и платежи", async () => {
  const { db, call } = setup();
  const now = Math.floor(Date.now() / 1000);
  const r = db.sqlite.prepare("INSERT INTO music_requests (tg_user_id, query, norm_query, status, created_at) VALUES (?, ?, ?, 'open', ?)");
  r.run("1", "Gaybulla", "gaybulla", now); r.run("2", "Gaybulla", "gaybulla", now); r.run("3", "Other", "other", now);
  assert.equal((await call(9, "/api/admin/requests")).status, 403);
  const req = await call(5, "/api/admin/requests");
  assert.deepEqual(req.body.requests.map(x => [x.query, x.users]), [["Gaybulla", 2], ["Other", 1]]);
  db.sqlite.prepare("INSERT INTO pack_payments (charge_id, order_id, tg_user_id, days, amount, paid_at) VALUES ('c1','o1','1',7,89,?)").run(now);
  const pay = await call(5, "/api/admin/payments");
  assert.equal(pay.status, 200);
  assert.deepEqual(pay.body.payments.map(x => [x.kind, x.amount]), [["7d", 89]]);
  assert.equal((await call(9, "/api/admin/payments")).status, 403);
});

test("Premium: итоги месяца и ссылка на плейлист; бесплатному закрыто", async () => {
  const { db, env, call } = setup();
  await call(5, "/api/me");
  assert.equal((await call(9, "/api/recap")).status, 403);
  await call(5, "/api/admin/grant", { userId: "5", days: 30 });
  const now = Math.floor(Date.now() / 1000);
  const ev = db.sqlite.prepare("INSERT INTO listen_events (tg_user_id, track_id, played_at, seconds) VALUES ('5', ?, ?, ?)");
  ev.run(1, now - 100, 120); ev.run(1, now - 90, 60); ev.run(2, now - 80, 30); ev.run(1, now - 40 * 86400, 999);
  const recap = await call(5, "/api/recap");
  assert.equal(recap.status, 200);
  assert.equal(recap.body.plays, 3);
  assert.equal(recap.body.seconds, 210);
  assert.equal(recap.body.topTracks[0].title, "Sevgi");
  assert.equal(recap.body.topArtists[0].name, "Ali");

  const created = await call(5, "/api/playlists", { action: "create", name: "Mening" });
  const id = created.body.playlist.id;
  await call(5, "/api/playlists", { action: "add", id, trackId: 2 });
  assert.equal((await call(9, "/api/playlist/share", { id })).status, 403);
  assert.equal((await call(5, "/api/playlist/share", { id: id + 100 })).status, 404);
  const share = await call(5, "/api/playlist/share", { id });
  assert.match(share.body.code, /^p\d+_[A-Za-z0-9_-]{12}$/);
  const shared = await call(9, "/api/playlist/shared", { code: share.body.code });
  assert.equal(shared.status, 200);
  assert.equal(shared.body.playlist.name, "Mening");
  assert.equal(shared.body.tracks[0].title, "Boshqa");
  const forged = share.body.code.slice(0, -1) + (share.body.code.endsWith("A") ? "B" : "A");
  assert.equal((await call(9, "/api/playlist/shared", { code: forged })).status, 404);
  assert.equal((await call(9, "/api/playlist/shared", { code: "p1_aaaaaaaaaaaa" })).status, 404);
  assert.ok(env);
});
