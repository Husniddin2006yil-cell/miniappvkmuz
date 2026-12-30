// Подарки: Premium другу и виртуальные стикеры. Оплата только Telegram Stars (XTR).
// Стикеры живут только внутри приложения: их нельзя вывести или продать, можно подарить дальше.
const nowSec = () => Math.floor(Date.now() / 1000);

export const GIFTS = [
  { code: "heart", stars: 5, emoji: "💖" }, { code: "rose", stars: 5, emoji: "🌹" },
  { code: "bear", stars: 10, emoji: "🧸" }, { code: "choco", stars: 10, emoji: "🍫" },
  { code: "cake", stars: 25, emoji: "🎂" }, { code: "bouquet", stars: 25, emoji: "💐" },
  { code: "box", stars: 50, emoji: "🎁" }, { code: "champagne", stars: 50, emoji: "🍾" },
  { code: "cup", stars: 100, emoji: "🏆" }, { code: "car", stars: 100, emoji: "🚗" },
  { code: "gem", stars: 250, emoji: "💎" }, { code: "crown", stars: 250, emoji: "👑" }, { code: "rocket", stars: 250, emoji: "🚀" },
];
export const PREMIUM_GIFT_DAYS = [7, 30, 90];
const USERNAME = /^[A-Za-z0-9_]{3,32}$/;
const GIFT_BY_CODE = new Map(GIFTS.map(g => [g.code, g]));
const cleanMessage = value => String(value || "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
export const isGiftPayload = payload => String(payload || "").startsWith("gf_");

export function createGifts({ UserError, tr, telegramApi, getUserLang, grantPremiumDays, premiumPrice, bonusUntil, formatDate }) {
  const fail = (lang, key, status = 409) => new UserError(tr(lang, key), status, "gift");

  function catalog(env) {
    return {
      stickers: GIFTS,
      premium: PREMIUM_GIFT_DAYS.map(days => ({ days, stars: premiumPrice(env, days) })),
    };
  }

  async function lookupUser(env, raw) {
    const name = String(raw || "").trim().replace(/^@/, "").replace(/^https?:\/\/t\.me\//i, "");
    if (!USERNAME.test(name)) return { name: null, user: null };
    const user = await env.DB.prepare("SELECT tg_user_id AS id, first_name AS firstName, username FROM app_users WHERE username = ? COLLATE NOCASE LIMIT 1").bind(name).first();
    return { name, user: user || null };
  }

  async function displayName(env, userId) {
    const row = await env.DB.prepare("SELECT first_name AS f, username AS u FROM app_users WHERE tg_user_id = ?").bind(String(userId)).first();
    return row?.f || (row?.u ? `@${row.u}` : "") || "—";
  }

  function whatText(lang, kind, item) {
    return kind === "premium" ? tr(lang, "gift.what.premium", { days: item }) : (GIFT_BY_CODE.get(item)?.emoji || "🎁");
  }

  async function createInvoice(env, buyerId, body, lang) {
    const kind = body.kind === "premium" ? "premium" : body.kind === "sticker" ? "sticker" : null;
    const item = String(body.item || "");
    let stars = null;
    if (kind === "premium") stars = PREMIUM_GIFT_DAYS.includes(Number(item)) ? premiumPrice(env, Number(item)) : null;
    if (kind === "sticker") stars = GIFT_BY_CODE.get(item)?.stars ?? null;
    if (!stars) throw fail(lang, "gift.err.item");
    const { name, user } = await lookupUser(env, body.username);
    if (!name) throw fail(lang, "gift.err.username", 400);
    if (user && String(user.id) === String(buyerId)) throw fail(lang, "gift.err.self");
    const now = nowSec();
    const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM gift_orders WHERE buyer_id = ? AND created_at > ?").bind(String(buyerId), now - 600).first();
    if (Number(recent?.n || 0) >= 8) throw fail(lang, "gift.err.toomany", 429);
    const orderId = crypto.randomUUID().replaceAll("-", "");
    const message = cleanMessage(body.message);
    await env.DB.prepare(
      "INSERT INTO gift_orders (order_id, buyer_id, recipient_id, recipient_username, kind, item, amount, message, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)"
    ).bind(orderId, String(buyerId), user ? String(user.id) : null, name, kind, item, stars, message, now, now).run();
    try {
      const invoiceUrl = await telegramApi(env, "createInvoiceLink", {
        title: tr(lang, "gift.title"),
        description: kind === "premium" ? tr(lang, "gift.desc.premium", { days: item, to: `@${name}` }) : tr(lang, "gift.desc.sticker", { to: `@${name}` }),
        payload: `gf_${orderId}`,
        provider_token: "",
        currency: "XTR",
        prices: [{ label: kind === "premium" ? tr(lang, "gift.what.premium", { days: item }) : `${GIFT_BY_CODE.get(item).emoji} ${tr(lang, "gift.title")}`, amount: stars }],
      });
      await env.DB.prepare("UPDATE gift_orders SET invoice_url = ?, updated_at = ? WHERE order_id = ?").bind(invoiceUrl, now, orderId).run();
      return { invoiceUrl, orderId, stars, known: Boolean(user) };
    } catch (error) {
      await env.DB.prepare("UPDATE gift_orders SET status = 'failed', updated_at = ? WHERE order_id = ?").bind(nowSec(), orderId).run();
      throw error;
    }
  }

  async function answerPreCheckout(env, query) {
    const order = await env.DB.prepare("SELECT buyer_id, amount, status FROM gift_orders WHERE order_id = ?").bind(String(query.invoice_payload).slice(3)).first();
    const valid = order && order.buyer_id === String(query.from?.id) && query.currency === "XTR"
      && Number(query.total_amount) === Number(order.amount) && order.status === "pending";
    if (valid) return telegramApi(env, "answerPreCheckoutQuery", { pre_checkout_query_id: query.id, ok: true });
    const lang = await getUserLang(env, query.from?.id, query.from?.language_code);
    return telegramApi(env, "answerPreCheckoutQuery", { pre_checkout_query_id: query.id, ok: false, error_message: tr(lang, "invoice.invalid") });
  }

  async function notify(env, userId, text) {
    await telegramApi(env, "sendMessage", { chat_id: userId, text }).catch(() => {});
  }

  // Выдаёт оплаченный подарок получателю. Повторный вызов безопасен.
  async function deliver(env, orderId) {
    const order = await env.DB.prepare("SELECT * FROM gift_orders WHERE order_id = ? AND status = 'paid' AND delivered = 0").bind(orderId).first();
    if (!order || !order.recipient_id) return false;
    const now = nowSec();
    if (order.kind === "premium") {
      await grantPremiumDays(env, order.recipient_id, Number(order.item), "pack", `gift:${orderId}`);
    } else {
      await env.DB.prepare("INSERT OR IGNORE INTO user_gifts (owner_id, code, from_id, message, order_id, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(order.recipient_id, order.item, order.buyer_id, order.message, orderId, now).run();
    }
    const marked = await env.DB.prepare("UPDATE gift_orders SET delivered = 1, updated_at = ? WHERE order_id = ? AND delivered = 0").bind(now, orderId).run();
    if (Number(marked?.meta?.changes || 0) !== 1) return true;
    const [rLang, bLang, fromName] = await Promise.all([getUserLang(env, order.recipient_id), getUserLang(env, order.buyer_id), displayName(env, order.buyer_id)]);
    await notify(env, order.recipient_id, tr(rLang, "gift.received", { from: fromName, what: whatText(rLang, order.kind, order.item) }));
    await notify(env, order.buyer_id, tr(bLang, "gift.sent", { to: `@${order.recipient_username}`, what: whatText(bLang, order.kind, order.item) }));
    return true;
  }

  async function recordPayment(env, message, updateId) {
    const payment = message.successful_payment;
    const userId = String(message.from?.id || "");
    const orderId = String(payment.invoice_payload || "").slice(3);
    const chargeId = String(payment.telegram_payment_charge_id || "");
    const order = await env.DB.prepare("SELECT order_id, buyer_id, amount, recipient_id, recipient_username FROM gift_orders WHERE order_id = ?").bind(orderId).first();
    const lang = await getUserLang(env, userId, message.from?.language_code);
    if (!order || !chargeId || order.buyer_id !== userId || payment.currency !== "XTR" || Number(payment.total_amount) !== Number(order.amount)) {
      console.error("Unmatched gift payment", updateId, orderId, userId);
      await telegramApi(env, "sendMessage", { chat_id: message.chat.id, text: tr(lang, "pay.unmatched", { support: tr(lang, "support") }) }).catch(() => {});
      return;
    }
    const paid = await env.DB.prepare("UPDATE gift_orders SET status = 'paid', charge_id = ?, updated_at = ? WHERE order_id = ? AND status = 'pending'").bind(chargeId, nowSec(), orderId).run();
    if (Number(paid?.meta?.changes || 0) !== 1) return;
    if (order.recipient_id) await deliver(env, orderId);
    else await notify(env, userId, tr(lang, "gift.pending", { to: `@${order.recipient_username}` }));
  }

  // Получатель, которого не было в приложении, получает подарок при первом входе.
  async function claimPending(env, userId, username) {
    const name = String(username || "");
    if (!name) return;
    const rows = await env.DB.prepare("SELECT order_id FROM gift_orders WHERE status = 'paid' AND delivered = 0 AND recipient_id IS NULL AND recipient_username = ? COLLATE NOCASE LIMIT 20").bind(name).all();
    for (const row of rows.results || []) {
      await env.DB.prepare("UPDATE gift_orders SET recipient_id = ? WHERE order_id = ? AND recipient_id IS NULL").bind(String(userId), row.order_id).run();
      await deliver(env, row.order_id).catch(error => console.error("gift claim failed", error?.message));
    }
  }

  async function mine(env, userId) {
    const rows = await env.DB.prepare(
      "SELECT g.id, g.code, g.message, g.created_at, g.seen_at, g.transferred, COALESCE(NULLIF(a.first_name, ''), a.username, '') AS fromName FROM user_gifts g LEFT JOIN app_users a ON a.tg_user_id = g.from_id WHERE g.owner_id = ? ORDER BY g.id DESC LIMIT 120"
    ).bind(String(userId)).all();
    const gifts = (rows.results || []).filter(r => GIFT_BY_CODE.has(r.code)).map(r => ({
      id: Number(r.id), code: r.code, emoji: GIFT_BY_CODE.get(r.code).emoji, stars: GIFT_BY_CODE.get(r.code).stars,
      message: r.message, from: r.fromName, at: Number(r.created_at), seen: r.seen_at !== null, transferred: Number(r.transferred),
    }));
    return { gifts, unseen: gifts.filter(g => !g.seen).length };
  }

  async function unseenCount(env, userId) {
    const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM user_gifts WHERE owner_id = ? AND seen_at IS NULL").bind(String(userId)).first();
    return Number(row?.n || 0);
  }

  async function markSeen(env, userId) {
    await env.DB.prepare("UPDATE user_gifts SET seen_at = ? WHERE owner_id = ? AND seen_at IS NULL").bind(nowSec(), String(userId)).run();
    return { ok: true };
  }

  async function transfer(env, userId, body, lang) {
    const id = Number(body.giftId);
    const { name, user } = await lookupUser(env, body.username);
    if (!name) throw fail(lang, "gift.err.username", 400);
    if (!user) throw fail(lang, "gift.err.unknown");
    if (String(user.id) === String(userId)) throw fail(lang, "gift.err.self");
    const gift = await env.DB.prepare("SELECT code FROM user_gifts WHERE id = ? AND owner_id = ?").bind(id, String(userId)).first();
    if (!gift) throw fail(lang, "gift.err.nogift", 404);
    const moved = await env.DB.prepare("UPDATE user_gifts SET owner_id = ?, from_id = ?, message = ?, seen_at = NULL, transferred = transferred + 1 WHERE id = ? AND owner_id = ?")
      .bind(String(user.id), String(userId), cleanMessage(body.message), id, String(userId)).run();
    if (Number(moved?.meta?.changes || 0) !== 1) throw fail(lang, "gift.err.nogift", 404);
    const [rLang, fromName] = await Promise.all([getUserLang(env, user.id), displayName(env, userId)]);
    await notify(env, user.id, tr(rLang, "gift.received", { from: fromName, what: whatText(rLang, "sticker", gift.code) }));
    return { ok: true, to: `@${user.username}` };
  }

  return { catalog, lookupUser, createInvoice, answerPreCheckout, recordPayment, claimPending, mine, unseenCount, markSeen, transfer, deliver };
}
