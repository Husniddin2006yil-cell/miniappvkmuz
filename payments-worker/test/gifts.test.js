// Подарки: Premium по username и виртуальные стикеры (только Stars, без вывода, можно передарить).
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";
import { BOT_TOKEN, signedInitData, webhookSecret, post, installFakeTelegram } from "./helpers/telegram.js";

let createD1 = null;
try { ({ createD1 } = await import("./helpers/d1.js")); } catch { console.warn("node:sqlite недоступен"); }
const it = createD1 ? test : test.skip;

const ALICE = { id: 1001, first_name: "Alice", username: "alice_a" };
const BOB = { id: 1002, first_name: "Bob", username: "Bob_B" };
const CARL = { id: 1003, first_name: "Carl", username: "carl_c" };
const DAY = 86_400;
let updateCounter = 9000;

function setup(t) {
  const db = createD1();
  const env = { DB: db, BOT_TOKEN, MINI_APP_URL: "https://app.test", ADMIN_IDS: "777" };
  const tg = installFakeTelegram({ handler: async method => (method === "createInvoiceLink" ? "https://t.me/$gift" : {}) });
  t.after(() => tg.restore());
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
const pay = (env, user, payload, amount, charge) => hook(env, { message: { from: user, chat: { id: user.id, type: "private" }, successful_payment: { currency: "XTR", total_amount: amount, invoice_payload: payload, telegram_payment_charge_id: charge } } });
const get = (db, sql, ...a) => db.sqlite.prepare(sql).get(...a);

it("каталог: 13 стикеров от 5 ⭐ и Premium 7/30/90", async t => {
  const { env } = setup(t);
  const r = await api(env, "/api/gifts", ALICE);
  assert.equal(r.status, 200);
  assert.equal(r.body.stickers.length, 13);
  assert.equal(Math.min(...r.body.stickers.map(g => g.stars)), 5);
  assert.deepEqual(r.body.premium.map(p => p.days), [7, 30, 90]);
  assert.deepEqual(r.body.gifts, []);
});

it("lookup по username (без @ и без регистра)", async t => {
  const { env } = setup(t);
  await api(env, "/api/me", BOB);
  assert.deepEqual((await api(env, "/api/gift/lookup", ALICE, { username: "@bob_b" })).body, { valid: true, found: true, name: "Bob" });
  assert.equal((await api(env, "/api/gift/lookup", ALICE, { username: "nobody_x" })).body.found, false);
  assert.equal((await api(env, "/api/gift/lookup", ALICE, { username: "a b" })).body.valid, false);
});

it("стикер: счёт, pre-checkout, оплата, дубль не удваивает, уведомления", async t => {
  const { env, db, tg } = setup(t);
  await api(env, "/api/me", ALICE); await api(env, "/api/me", BOB);
  const inv = await api(env, "/api/gift/invoice", ALICE, { kind: "sticker", item: "rose", username: "bob_b", message: "Tug'ilgan kun\u0000 muborak" });
  assert.equal(inv.status, 200);
  assert.equal(inv.body.stars, 5);
  assert.equal(inv.body.known, true);
  const created = tg.calls.find(c => c.method === "createInvoiceLink").payload;
  assert.equal(created.currency, "XTR");
  assert.equal(created.prices[0].amount, 5);
  assert.equal(created.payload, `gf_${inv.body.orderId}`);
  assert.equal(created.subscription_period, undefined);
  const okOf = () => tg.calls.filter(c => c.method === "answerPreCheckoutQuery").at(-1).payload.ok;
  await hook(env, { pre_checkout_query: { id: "a", from: ALICE, currency: "XTR", total_amount: 1, invoice_payload: created.payload } });
  assert.equal(okOf(), false);
  await hook(env, { pre_checkout_query: { id: "b", from: CARL, currency: "XTR", total_amount: 5, invoice_payload: created.payload } });
  assert.equal(okOf(), false, "чужой заказ нельзя оплатить");
  await hook(env, { pre_checkout_query: { id: "c", from: ALICE, currency: "XTR", total_amount: 5, invoice_payload: created.payload } });
  assert.equal(okOf(), true);

  await pay(env, ALICE, created.payload, 5, "g-1");
  await pay(env, ALICE, created.payload, 5, "g-1");
  assert.equal(get(db, "SELECT COUNT(*) n FROM user_gifts").n, 1);
  const bob = await api(env, "/api/gifts", BOB);
  assert.equal(bob.body.gifts.length, 1);
  assert.equal(bob.body.gifts[0].code, "rose");
  assert.equal(bob.body.gifts[0].from, "Alice");
  assert.equal(bob.body.gifts[0].message, "Tug'ilgan kun muborak");
  assert.equal(bob.body.unseen, 1);
  assert.equal((await api(env, "/api/me", BOB)).body.newGifts, 1);
  const texts = tg.calls.filter(c => c.method === "sendMessage");
  assert.equal(texts.filter(c => String(c.payload.chat_id) === "1002").length, 1);
  assert.equal(texts.filter(c => String(c.payload.chat_id) === "1001").length, 1);
  await api(env, "/api/gift/seen", BOB);
  assert.equal((await api(env, "/api/me", BOB)).body.newGifts, 0);
  // после оплаты повторно оплатить нельзя
  await hook(env, { pre_checkout_query: { id: "d", from: ALICE, currency: "XTR", total_amount: 5, invoice_payload: created.payload } });
  assert.equal(okOf(), false);
});

it("Premium в подарок: дни у получателя, не у дарителя", async t => {
  const { env } = setup(t);
  await api(env, "/api/me", ALICE); await api(env, "/api/me", BOB);
  const inv = await api(env, "/api/gift/invoice", ALICE, { kind: "premium", item: 30, username: "Bob_B" });
  assert.equal(inv.body.stars, 199);
  await pay(env, ALICE, `gf_${inv.body.orderId}`, 199, "g-p");
  await pay(env, ALICE, `gf_${inv.body.orderId}`, 199, "g-p");
  const bob = (await api(env, "/api/me", BOB)).body;
  assert.equal(bob.plan, "premium");
  const left = bob.bonusUntil - Math.floor(Date.now() / 1000);
  assert.ok(left > 29.9 * DAY && left <= 30 * DAY + 5);
  assert.equal((await api(env, "/api/me", ALICE)).body.plan, "free");
});

it("неизвестный username: подарок ждёт и выдаётся при первом входе", async t => {
  const { env, db } = setup(t);
  await api(env, "/api/me", ALICE);
  const inv = await api(env, "/api/gift/invoice", ALICE, { kind: "sticker", item: "crown", username: "carl_c" });
  assert.equal(inv.body.known, false);
  await pay(env, ALICE, `gf_${inv.body.orderId}`, 250, "g-w");
  assert.equal(get(db, "SELECT COUNT(*) n FROM user_gifts").n, 0);
  const me = (await api(env, "/api/me", CARL)).body;
  assert.equal(me.newGifts, 1);
  assert.equal((await api(env, "/api/gifts", CARL)).body.gifts[0].code, "crown");
  await api(env, "/api/me", CARL);
  assert.equal(get(db, "SELECT COUNT(*) n FROM user_gifts").n, 1, "повторный вход не дублирует");
});

it("проверки: себе нельзя, неверный товар, лимит заказов", async t => {
  const { env } = setup(t);
  await api(env, "/api/me", ALICE);
  assert.equal((await api(env, "/api/gift/invoice", ALICE, { kind: "sticker", item: "rose", username: "alice_a" })).status, 409);
  assert.equal((await api(env, "/api/gift/invoice", ALICE, { kind: "sticker", item: "nope", username: "bob_b" })).status, 409);
  assert.equal((await api(env, "/api/gift/invoice", ALICE, { kind: "premium", item: 5, username: "bob_b" })).status, 409);
  assert.equal((await api(env, "/api/gift/invoice", ALICE, { kind: "sticker", item: "rose", username: "x" })).status, 400);
  for (let i = 0; i < 8; i++) assert.equal((await api(env, "/api/gift/invoice", ALICE, { kind: "sticker", item: "rose", username: "bob_b" })).status, 200);
  assert.equal((await api(env, "/api/gift/invoice", ALICE, { kind: "sticker", item: "rose", username: "bob_b" })).status, 429);
});

it("передарить стикер: только владелец, только известному пользователю, не себе", async t => {
  const { env } = setup(t);
  await api(env, "/api/me", ALICE); await api(env, "/api/me", BOB); await api(env, "/api/me", CARL);
  const inv = await api(env, "/api/gift/invoice", ALICE, { kind: "sticker", item: "gem", username: "Bob_B" });
  await pay(env, ALICE, `gf_${inv.body.orderId}`, 250, "g-t");
  const giftId = (await api(env, "/api/gifts", BOB)).body.gifts[0].id;
  assert.equal((await api(env, "/api/gift/transfer", CARL, { giftId, username: "alice_a" })).status, 404, "чужой не может");
  assert.equal((await api(env, "/api/gift/transfer", BOB, { giftId, username: "bob_b" })).status, 409);
  assert.equal((await api(env, "/api/gift/transfer", BOB, { giftId, username: "ghost_user" })).status, 409);
  const ok = await api(env, "/api/gift/transfer", BOB, { giftId, username: "@carl_c", message: "Senga!" });
  assert.equal(ok.status, 200);
  assert.equal((await api(env, "/api/gifts", BOB)).body.gifts.length, 0);
  const carl = (await api(env, "/api/gifts", CARL)).body;
  assert.equal(carl.gifts[0].code, "gem");
  assert.equal(carl.gifts[0].from, "Bob");
  assert.equal(carl.gifts[0].transferred, 1);
  assert.equal(carl.unseen, 1);
});
