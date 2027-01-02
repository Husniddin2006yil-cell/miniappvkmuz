// Рост и монетизация: бонусные дни, рефералы, реклама, статистика, админ-панель, пакеты 7/90 дней.
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";
import { BOT_TOKEN, signedInitData, webhookSecret, post, installFakeTelegram } from "./helpers/telegram.js";

let createD1 = null;
try { ({ createD1 } = await import("./helpers/d1.js")); } catch { console.warn("node:sqlite недоступен"); }
const it = createD1 ? test : test.skip;

const ADMIN = { id: 777, first_name: "Admin" };
const ALICE = { id: 1001, first_name: "Alice" };
const BOB = { id: 1002, first_name: "Bob" };
const DAY = 86_400;
let updateCounter = 5000;

function setup(t, extraEnv = {}) {
  const db = createD1();
  const env = { DB: db, BOT_TOKEN, MINI_APP_URL: "https://app.test", ADMIN_IDS: "777", ...extraEnv };
  const tg = installFakeTelegram({ handler: async method => (method === "createInvoiceLink" ? "https://t.me/$inv" : {}) });
  t.after(() => tg.restore());
  for (let i = 1; i <= 4; i++) {
    db.sqlite.prepare("INSERT INTO tracks (file_unique_id, file_id, title, performer, duration, file_size, mime_type, search_text, added_at) VALUES (?, ?, ?, ?, 100, 10, 'audio/mpeg', ?, ?)")
      .run(`u${i}`, `F${i}`, `Song ${i}`, i <= 3 ? "Band A" : "", `song ${i}`, 1000 + i);
  }
  return { db, env, tg };
}

async function api(env, path, user, body = {}) {
  const r = await worker.fetch(post(path, { initData: await signedInitData(user), ...body }), env);
  return { status: r.status, body: await r.json() };
}
async function hook(env, update) {
  const r = await worker.fetch(post("/telegram/webhook", { update_id: ++updateCounter, ...update }, { "X-Telegram-Bot-Api-Secret-Token": await webhookSecret() }), env);
  assert.equal(r.status, 200);
}
const start = (user, payload) => ({ message: { from: user, chat: { id: user.id, type: "private" }, text: `/start ${payload}`.trim() } });
const get = (db, sql, ...a) => db.sqlite.prepare(sql).get(...a);
function pay(env, user, payload, amount, charge, extra = {}) {
  return hook(env, { message: { from: user, chat: { id: user.id, type: "private" }, successful_payment: { currency: "XTR", total_amount: amount, invoice_payload: payload, telegram_payment_charge_id: charge, ...extra } } });
}
async function buyPremium(env, user, charge, extra = {}) {
  const inv = await api(env, "/api/create-invoice", user, { plan: "premium" });
  assert.equal(inv.status, 200);
  await pay(env, user, inv.body.orderId, 199, charge, { is_recurring: true, is_first_recurring: true, subscription_expiration_date: Math.floor(Date.now() / 1000) + 30 * DAY, ...extra });
}

it("бонусные дни дают PREMIUM и складываются; дубль события не начисляется", async t => {
  const { env } = setup(t);
  await api(env, "/api/me", ALICE);
  const G = await import("../growth.js");
  assert.ok(G.createGrowth);
  assert.equal((await api(env, "/api/me", ALICE)).body.plan, "free");
  // начисляем через рекламу
  const e2 = { ...env, ADSGRAM_BLOCK_ID: "b1", ADS_MIN_SECONDS: "0" };
  for (let i = 0; i < 10; i++) {
    const s = await api(e2, "/api/ads/start", ALICE);
    assert.equal(s.status, 200);
    const c = await api(e2, "/api/ads/complete", ALICE, { viewId: s.body.viewId });
    assert.equal(c.body.counted, true);
  }
  const me = (await api(e2, "/api/me", ALICE)).body;
  assert.equal(me.plan, "premium");
  assert.equal(me.limits.downloads, true);
  assert.equal(me.active, false, "платной подписки нет");
  const left = me.bonusUntil - Math.floor(Date.now() / 1000);
  assert.ok(left > 6.9 * DAY && left <= 7 * DAY + 5);
  // 11-я попытка в тот же день отклоняется, дни не растут
  assert.equal((await api(e2, "/api/ads/start", ALICE)).status, 429);
  assert.equal((await api(e2, "/api/ads/status", ALICE)).body.rewardedToday, true);
});

it("реклама: выключена без ADSGRAM_BLOCK_ID, слишком быстрый показ и чужой viewId не засчитываются", async t => {
  const { env } = setup(t);
  assert.equal((await api(env, "/api/ads/status", ALICE)).body.enabled, false);
  assert.equal((await api(env, "/api/ads/start", ALICE)).status, 409);
  const e2 = { ...env, ADSGRAM_BLOCK_ID: "b1" }; // минимум 5 секунд по умолчанию
  const s = await api(e2, "/api/ads/start", ALICE);
  assert.equal((await api(e2, "/api/ads/complete", ALICE, { viewId: s.body.viewId })).status, 400);
  const e3 = { ...e2, ADS_MIN_SECONDS: "0" };
  assert.equal((await api(e3, "/api/ads/complete", BOB, { viewId: s.body.viewId })).status, 400, "чужой просмотр");
  assert.equal((await api(e3, "/api/ads/complete", ALICE, { viewId: s.body.viewId })).body.counted, true);
  assert.equal((await api(e3, "/api/ads/complete", ALICE, { viewId: s.body.viewId })).body.counted, false, "повтор не считается");
  assert.equal((await api(e3, "/api/ads/status", ALICE)).body.done, 1);
});

it("реклама с секретом провайдера: без callback не засчитывается, с неверным секретом — тоже", async t => {
  const { env } = setup(t);
  const e = { ...env, ADSGRAM_BLOCK_ID: "b1", ADS_MIN_SECONDS: "0", ADS_REWARD_SECRET: "s3cret" };
  const s = await api(e, "/api/ads/start", ALICE);
  const early = await api(e, "/api/ads/complete", ALICE, { viewId: s.body.viewId });
  assert.equal(early.body.pending, true);
  assert.equal(early.body.done, 0);
  const bad = await worker.fetch(new Request("https://worker.test/api/ads/reward?userid=1001&secret=wrong"), e);
  assert.equal(bad.status, 403);
  assert.equal((await api(e, "/api/ads/complete", ALICE, { viewId: s.body.viewId })).body.pending, true);
  const good = await worker.fetch(new Request("https://worker.test/api/ads/reward?userid=1001&secret=s3cret"), e);
  assert.equal(good.status, 200);
  const done = await api(e, "/api/ads/complete", ALICE, { viewId: s.body.viewId });
  assert.equal(done.body.counted, true);
  assert.equal(done.body.done, 1);
  // без настроенного секрета callback-адрес всегда закрыт
  const closed = await worker.fetch(new Request("https://worker.test/api/ads/reward?userid=1001&secret="), { ...env });
  assert.equal(closed.status, 403);
});

it("потолок накопления рекламных дней (ADS_CAP_DAYS)", async t => {
  const { env, db } = setup(t);
  const G = (await import("../growth.js")).createGrowth;
  void G;
  const e = { ...env, ADSGRAM_BLOCK_ID: "b1", ADS_MIN_SECONDS: "0", ADS_CAP_DAYS: "10" };
  await api(e, "/api/me", ALICE);
  const now = Math.floor(Date.now() / 1000);
  db.sqlite.prepare("INSERT INTO bonus_premium (tg_user_id, expires_at) VALUES ('1001', ?)").run(now + 9 * DAY);
  for (let i = 0; i < 10; i++) {
    const s = await api(e, "/api/ads/start", ALICE);
    await api(e, "/api/ads/complete", ALICE, { viewId: s.body.viewId });
  }
  const left = get(db, "SELECT expires_at FROM bonus_premium WHERE tg_user_id = '1001'").expires_at - now;
  assert.ok(left <= 10 * DAY + 5 && left >= 9 * DAY, `left=${left}`);
});

it("реферал: нужен Start нового пользователя и 1 прослушанный трек; награда 15 дней один раз за покупку", async t => {
  const { env, db, tg } = setup(t);
  await api(env, "/api/me", ALICE); // у Alice есть аккаунт
  await hook(env, start(BOB, "r1001"));
  assert.equal(get(db, "SELECT inviter_id FROM referrals WHERE invitee_id = '1002'").inviter_id, "1001");
  assert.equal((await api(env, "/api/referral", ALICE)).body.pending, 1);
  assert.equal((await api(env, "/api/referral", ALICE)).body.invited, 0);

  // покупка до прослушивания трека — награды нет
  await buyPremium(env, BOB, "chg-early");
  assert.equal(get(db, "SELECT COUNT(*) n FROM premium_grants WHERE source = 'referral'").n, 0);
  // отдельный пользователь: слушает трек и покупает
  const CARL = { id: 1003, first_name: "Carl" };
  await hook(env, start(CARL, "r1001"));
  await api(env, "/api/play", CARL, { trackId: 1 });
  assert.equal((await api(env, "/api/referral", ALICE)).body.invited, 1);
  assert.ok(tg.calls.some(c => c.method === "sendMessage" && c.payload.chat_id === 1001 && /🎉/.test(c.payload.text)));
  await buyPremium(env, CARL, "chg-1");
  const info = (await api(env, "/api/referral", ALICE)).body;
  assert.equal(info.rewardedDays, 15);
  const left = info.bonusUntil - Math.floor(Date.now() / 1000);
  assert.ok(left > 14.9 * DAY && left <= 15 * DAY + 5);
  assert.ok(tg.calls.some(c => c.method === "sendMessage" && c.payload.chat_id === 1001 && /🎁/.test(c.payload.text)));
  // повторное уведомление Telegram о том же платеже (другой update_id) не даёт вторую награду
  await pay(env, CARL, (get(db, "SELECT order_id FROM orders WHERE tg_user_id = '1003'")).order_id, 199, "chg-1", { is_first_recurring: true, is_recurring: true });
  assert.equal(get(db, "SELECT COUNT(*) n FROM premium_grants WHERE source = 'referral'").n, 1);
  assert.equal((await api(env, "/api/referral", ALICE)).body.bonusUntil, info.bonusUntil, "дни не должны удлиниться");
  // автопродление (не первая оплата) награды не даёт
  await pay(env, CARL, get(db, "SELECT order_id FROM orders WHERE tg_user_id = '1003'").order_id, 199, "chg-renew", { is_recurring: true, is_first_recurring: false, subscription_expiration_date: Math.floor(Date.now() / 1000) + 60 * DAY });
  assert.equal(get(db, "SELECT COUNT(*) n FROM premium_grants WHERE source = 'referral'").n, 1);
});

it("реферал: себя пригласить нельзя, существующего пользователя — нельзя, у приглашённого один пригласивший", async t => {
  const { env, db } = setup(t);
  await api(env, "/api/me", ALICE);
  await api(env, "/api/me", BOB);
  await hook(env, start(ALICE, "r1001")); // сам себя
  await hook(env, start(BOB, "r1001")); // Боб уже пользовался приложением
  assert.equal(get(db, "SELECT COUNT(*) n FROM referrals").n, 0);
  const NEW = { id: 2001, first_name: "New" };
  await hook(env, start(NEW, "r1001"));
  await hook(env, start(NEW, "r1002"));
  assert.equal(get(db, "SELECT inviter_id FROM referrals WHERE invitee_id = '2001'").inviter_id, "1001");
  assert.equal(get(db, "SELECT COUNT(*) n FROM referrals").n, 1);
  await hook(env, start({ id: 2002, first_name: "X" }, "r999999")); // пригласивший неизвестен
  await hook(env, start({ id: 2003, first_name: "Y" }, "rabc"));
  assert.equal(get(db, "SELECT COUNT(*) n FROM referrals").n, 1);
});

it("пакеты 7/90 дней: счёт без подписки, PREMIUM-бонус, дубль не удваивает, старые платежи не затронуты", async t => {
  const { env, db, tg } = setup(t, { PACK7_STARS: "50" });
  const me = (await api(env, "/api/me", ALICE)).body;
  assert.deepEqual(me.packs, { 7: { stars: 50 }, 30: { stars: 199 }, 90: { stars: 749 } });
  assert.deepEqual(me.firstOffer, { 7: 15 }, "первая покупка — акция 15 ⭐");
  assert.equal((await api(env, "/api/pack-invoice", ALICE, { days: 30 })).status, 409);
  const inv = await api(env, "/api/pack-invoice", ALICE, { days: 7 });
  assert.equal(inv.status, 200);
  const created = tg.calls.find(c => c.method === "createInvoiceLink").payload;
  assert.equal(created.subscription_period, undefined, "пакет — не подписка");
  assert.equal(created.prices[0].amount, 15);
  assert.equal(created.payload, `pk_${inv.body.orderId}`);
  // неверная сумма отклоняется на pre_checkout
  await hook(env, { pre_checkout_query: { id: "q1", from: ALICE, currency: "XTR", total_amount: 1, invoice_payload: created.payload } });
  assert.equal(tg.calls.filter(c => c.method === "answerPreCheckoutQuery").at(-1).payload.ok, false);
  await hook(env, { pre_checkout_query: { id: "q2", from: ALICE, currency: "XTR", total_amount: 15, invoice_payload: created.payload } });
  assert.equal(tg.calls.filter(c => c.method === "answerPreCheckoutQuery").at(-1).payload.ok, true);
  // чужой пользователь не может оплатить чужой заказ
  await hook(env, { pre_checkout_query: { id: "q3", from: BOB, currency: "XTR", total_amount: 15, invoice_payload: created.payload } });
  assert.equal(tg.calls.filter(c => c.method === "answerPreCheckoutQuery").at(-1).payload.ok, false);

  await pay(env, ALICE, created.payload, 15, "pk-1");
  await pay(env, ALICE, created.payload, 15, "pk-1");
  const after = (await api(env, "/api/me", ALICE)).body;
  assert.equal(after.plan, "premium");
  const left = after.bonusUntil - Math.floor(Date.now() / 1000);
  assert.ok(left > 6.9 * DAY && left <= 7 * DAY + 5);
  assert.equal(get(db, "SELECT COUNT(*) n FROM pack_payments").n, 1);
  assert.equal(get(db, "SELECT COUNT(*) n FROM payments").n, 0);
  assert.equal(get(db, "SELECT COUNT(*) n FROM subscriptions").n, 0);
  // акция одноразовая: следующий пакет 7 дней — по обычной цене
  const again = await api(env, "/api/me", ALICE);
  assert.equal(again.body.firstOffer, null);
  const inv7 = await api(env, "/api/pack-invoice", ALICE, { days: 7 });
  assert.equal(tg.calls.filter(c => c.method === "createInvoiceLink").at(-1).payload.prices[0].amount, 50);
  void inv7;
  // второй пакет складывается
  const inv2 = await api(env, "/api/pack-invoice", ALICE, { days: 90 });
  await pay(env, ALICE, `pk_${inv2.body.orderId}`, 749, "pk-2");
  const total = (await api(env, "/api/me", ALICE)).body.bonusUntil - Math.floor(Date.now() / 1000);
  assert.ok(total > 96.9 * DAY && total <= 97 * DAY + 5);
});

it("пакет приглашённого даёт пригласившему 15 дней", async t => {
  const { env, db } = setup(t);
  await api(env, "/api/me", ALICE);
  await hook(env, start(BOB, "r1001"));
  await api(env, "/api/play", BOB, { trackId: 2 });
  const cheap = await api(env, "/api/pack-invoice", BOB, { days: 7 });
  await pay(env, BOB, `pk_${cheap.body.orderId}`, 15, "pk-cheap");
  assert.equal(get(db, "SELECT COUNT(*) n FROM premium_grants WHERE source = 'referral'").n, 0, "акция 15 ⭐ награды не даёт");
  const inv = await api(env, "/api/pack-invoice", BOB, { days: 90 });
  await pay(env, BOB, `pk_${inv.body.orderId}`, 749, "pk-ref");
  assert.equal(get(db, "SELECT COUNT(*) n FROM premium_grants WHERE source = 'referral' AND tg_user_id = '1001'").n, 1);
});

it("статистика прослушиваний: количество, секунды, топ-трек и топ-исполнитель", async t => {
  const { env } = setup(t);
  for (const id of [1, 1, 2, 4, 1]) {
    await api(env, "/api/play", ALICE, { trackId: id });
    await api(env, "/api/listen", ALICE, { trackId: id, seconds: 30 });
  }
  await api(env, "/api/listen", ALICE, { trackId: 1, seconds: 99999 }); // ограничено 120
  const s = (await api(env, "/api/stats", ALICE)).body;
  assert.equal(s.plays, 5);
  assert.equal(s.seconds, 150 + 120);
  assert.equal(s.topTrack.id, 1);
  assert.equal(s.topTrack.plays, 3);
  assert.equal(s.topArtist.name, "Band A");
  assert.equal(s.topArtist.plays, 4);
  const empty = (await api(env, "/api/stats", BOB)).body;
  assert.deepEqual([empty.plays, empty.seconds, empty.topTrack, empty.topArtist], [0, 0, null, null]);
});

it("админ-панель: только для администратора; статистика, премиум-список, реклама", async t => {
  const { env, db } = setup(t);
  await api(env, "/api/me", ALICE);
  for (const path of ["/api/admin/stats", "/api/admin/premium", "/api/admin/ads"]) {
    assert.equal((await api(env, path, ALICE)).status, 403, path);
  }
  assert.equal((await api(env, "/api/me", ALICE)).body.isAdmin, false);
  assert.equal((await api(env, "/api/me", ADMIN)).body.isAdmin, true);

  await buyPremium(env, ALICE, "adm-1");
  const stats = (await api(env, "/api/admin/stats", ADMIN)).body;
  assert.equal(stats.users.total, 2);
  assert.equal(stats.premium.paidPremium, 1);
  assert.equal(stats.revenue.stars, 199);
  assert.equal(stats.content.tracks, 4);
  const list = (await api(env, "/api/admin/premium", ADMIN)).body.users;
  assert.equal(list.length, 1);
  assert.equal(list[0].id, "1001");

  assert.equal((await api(env, "/api/admin/ads", ADMIN, { action: "create", kind: "image", mediaUrl: "http://x/y.png" })).status, 400);
  assert.equal((await api(env, "/api/admin/ads", ADMIN, { action: "create", kind: "image", mediaUrl: "javascript:alert(1)" })).status, 400);
  const made = await api(env, "/api/admin/ads", ADMIN, { action: "create", kind: "video", title: "Promo", mediaUrl: "https://cdn.test/v.mp4", linkUrl: "https://shop.test" });
  assert.equal(made.body.ads.length, 1);
  const adId = made.body.ads[0].id;
  // бесплатный пользователь видит объявление, Premium — нет
  const feed = await api(env, "/api/ads/feed", BOB);
  assert.equal(feed.body.ad.id, adId);
  await api(env, "/api/ads/event", BOB, { id: adId, type: "click" });
  assert.equal((await api(env, "/api/ads/feed", ALICE)).body.ad, null);
  assert.equal((await api(env, "/api/admin/ads", ADMIN, {})).body.ads[0].clicks, 1);
  assert.equal((await api(env, "/api/admin/ads", ADMIN, { action: "toggle", id: adId })).body.ads[0].active, false);
  assert.equal((await api(env, "/api/ads/feed", BOB)).body.ad, null);
  assert.equal((await api(env, "/api/admin/ads", ADMIN, { action: "delete", id: adId })).body.ads.length, 0);
  assert.equal(get(db, "SELECT COUNT(*) n FROM ads").n, 0);
});

it("обычная оплата PRO/PREMIUM работает как раньше", async t => {
  const { env, db } = setup(t);
  await buyPremium(env, ALICE, "legacy-1");
  const me = (await api(env, "/api/me", ALICE)).body;
  assert.equal(me.plan, "premium");
  assert.equal(me.active, true);
  assert.equal(me.bonusUntil, null);
  assert.equal(get(db, "SELECT COUNT(*) n FROM payments").n, 1);
});

async function sign(secret, impId, userId, ts) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${impId}:${userId}:${ts}`));
  return Array.from(new Uint8Array(mac), b => b.toString(16).padStart(2, "0")).join("");
}
const cbUrl = (p) => new Request(`https://worker.test/api/ads/cleanads?${new URLSearchParams(p)}`);

it("CleanAds: награда только после подписанного уведомления, повтор imp_id и чужая подпись отклоняются", async t => {
  const { env, db } = setup(t);
  const e = { ...env, CLEANADS_PLACEMENT_ID: "pl_test", CLEANADS_CALLBACK_SECRET: "cb-secret", ADS_MIN_SECONDS: "0", CLEANADS_TEST: "1" };
  const st = (await api(e, "/api/ads/status", ALICE)).body;
  assert.equal(st.provider, "cleanads");
  assert.equal(st.placementId, "pl_test");
  assert.equal(st.test, true);
  assert.equal(st.verified, true);
  const ts = Math.floor(Date.now() / 1000);
  const ok = async (impId, user = "1001", when = ts, secret = "cb-secret") =>
    (await worker.fetch(cbUrl({ imp_id: impId, placement_id: "pl_test", user_id: user, ts: when, sig: await sign(secret, impId, user, when) }), e)).status;

  const v1 = await api(e, "/api/ads/start", ALICE);
  // без уведомления просмотр не засчитывается (клиент один показал бы рекламу и сам сказал «досмотрел»)
  assert.equal((await api(e, "/api/ads/complete", ALICE, { viewId: v1.body.viewId })).body.pending, true);
  assert.equal(await ok("imp-1", "1001", ts, "wrong"), 403, "чужая подпись");
  assert.equal(await ok("imp-1", "1001", ts - 3600), 403, "устаревшее время");
  assert.equal((await worker.fetch(cbUrl({ imp_id: "imp-1", placement_id: "other", user_id: "1001", ts, sig: await sign("cb-secret", "imp-1", "1001", ts) }), e)).status, 403, "чужая площадка");
  assert.equal((await api(e, "/api/ads/complete", ALICE, { viewId: v1.body.viewId })).body.pending, true);
  assert.equal(await ok("imp-1"), 200);
  const done = await api(e, "/api/ads/complete", ALICE, { viewId: v1.body.viewId });
  assert.equal(done.body.counted, true);
  // тот же imp_id второй раз не даёт засчитать следующий просмотр
  const v2 = await api(e, "/api/ads/start", ALICE);
  assert.equal(await ok("imp-1"), 403);
  assert.equal((await api(e, "/api/ads/complete", ALICE, { viewId: v2.body.viewId })).body.pending, true);
  assert.equal(await ok("imp-2"), 200);
  assert.equal((await api(e, "/api/ads/complete", ALICE, { viewId: v2.body.viewId })).body.done, 2);
  assert.equal(get(db, "SELECT COUNT(*) n FROM ad_views WHERE imp_id IS NOT NULL").n, 2);
  // уведомление для другого пользователя не засчитывает просмотр Алисы
  const v3 = await api(e, "/api/ads/start", ALICE);
  assert.equal(await ok("imp-3", "1002"), 403, "у Боба нет ожидающего просмотра");
  assert.equal((await api(e, "/api/ads/complete", ALICE, { viewId: v3.body.viewId })).body.pending, true);
  // без секрета на сервере адрес закрыт
  const noSecret = { ...e, CLEANADS_CALLBACK_SECRET: "" };
  assert.equal((await worker.fetch(cbUrl({ imp_id: "x", user_id: "1001", ts, sig: await sign("anything", "x", "1001", ts) }), noSecret)).status, 403);
});

it("CleanAds: уведомление пришло ПОСЛЕ того, как приложение перестало ждать — просмотр засчитывается при следующем обращении", async t => {
  const { env } = setup(t);
  const e = { ...env, CLEANADS_PLACEMENT_ID: "pl_test", CLEANADS_CALLBACK_SECRET: "cb-secret", ADS_MIN_SECONDS: "0" };
  const ts = Math.floor(Date.now() / 1000);
  const v = await api(e, "/api/ads/start", ALICE);
  assert.equal((await api(e, "/api/ads/complete", ALICE, { viewId: v.body.viewId })).body.pending, true);
  const res = await worker.fetch(cbUrl({ imp_id: "late-1", placement_id: "pl_test", user_id: "1001", ts, sig: await sign("cb-secret", "late-1", "1001", ts) }), e);
  assert.equal(res.status, 200);
  // приложение снова спрашивает статус → просмотр уже учтён, счётчик растёт
  assert.equal((await api(e, "/api/ads/status", ALICE)).body.done, 1);
  // повторный вызов не удваивает
  assert.equal((await api(e, "/api/ads/status", ALICE)).body.done, 1);
});

it("Premium (Stars или бонусные дни) скрывает всю рекламу; после окончания срока — обычный режим", async t => {
  const { env, db } = setup(t, { CLEANADS_BANNER_PLACEMENT_ID: "pl_b" });
  db.sqlite.prepare("INSERT INTO ads (kind, title, media_url, link_url, active, created_at) VALUES ('image','A','https://x.test/a.png','',1,1)").run();
  const now = Math.floor(Date.now() / 1000);
  // обычный пользователь: реклама есть
  assert.equal((await api(env, "/api/ads/feed", BOB)).body.ad.title, "A");
  assert.equal((await api(env, "/api/me", BOB)).body.plan, "free");

  // бонусные дни: реклама скрыта
  db.sqlite.prepare("INSERT INTO bonus_premium (tg_user_id, expires_at) VALUES ('1002', ?)").run(now + DAY);
  assert.equal((await api(env, "/api/me", BOB)).body.plan, "premium");
  assert.equal((await api(env, "/api/ads/feed", BOB)).body.ad, null);
  // срок вышел → сразу обычный режим и реклама снова показывается (без ручных действий)
  db.sqlite.prepare("UPDATE bonus_premium SET expires_at = ? WHERE tg_user_id = '1002'").run(now - 5);
  assert.equal((await api(env, "/api/me", BOB)).body.plan, "free");
  assert.equal((await api(env, "/api/ads/feed", BOB)).body.ad.title, "A");

  // Stars: активируется только после подтверждения Telegram (successful_payment), не после создания счёта
  const inv = await api(env, "/api/create-invoice", ALICE, { plan: "premium" });
  assert.equal(inv.status, 200);
  assert.equal((await api(env, "/api/me", ALICE)).body.plan, "free", "счёт создан, но не оплачен");
  assert.equal((await api(env, "/api/ads/feed", ALICE)).body.ad.title, "A");
  await pay(env, ALICE, inv.body.orderId, 199, "stars-1", { is_recurring: true, is_first_recurring: true, subscription_expiration_date: now + 30 * DAY });
  assert.equal((await api(env, "/api/me", ALICE)).body.plan, "premium");
  assert.equal((await api(env, "/api/ads/feed", ALICE)).body.ad, null);
  // подписка истекла → обычный режим
  db.sqlite.prepare("UPDATE subscriptions SET expires_at = ? WHERE tg_user_id = '1001'").run(now - 5);
  assert.equal((await api(env, "/api/me", ALICE)).body.plan, "free");
  assert.equal((await api(env, "/api/ads/feed", ALICE)).body.ad.title, "A");
});
