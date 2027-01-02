import { LANGS, LOCALES, normalizeLang, botText as tr } from "./texts.js";
import { createGrowth, packPrices } from "./growth.js";
import { cleanQuery, searchArchive } from "./archive.js";
import { searchCcMixter } from "./ccmixter.js";
import { searchYouTube, YouTubeError } from "./youtube.js";
import { createDiscover, parseTags } from "./discover.js";
import { fetchAudiusStream, isAudiusPageUrl, isAudiusStreamUrl, searchAudius } from "./audius.js";
import { queryVariants } from "./translit.js";
import { adminTrends, claimStreak, recordActivity, streakInfo, trackEvent } from "./stats.js";
import { createGifts, isGiftPayload } from "./gifts.js";
import { createRecap } from "./recap.js";
import { createEngage } from "./engage.js";
import { findCoverUrl, isAllowedCoverUrl } from "./covers.js";

const PLANS = {
  pro: { name: "PRO", stars: 99 },
  premium: { name: "PREMIUM", stars: 199 },
};
const SUBSCRIPTION_PERIOD = 2_592_000; // Telegram requires 30 days for bot subscriptions.
const INIT_DATA_MAX_AGE = 21_600;
const PAYMENT_BOT_API = "https://api.telegram.org/bot";
const TELEGRAM_FILE_API = "https://api.telegram.org/file/bot";

// Что доступно на каждом тарифе. null = без ограничений.
const LIMITS = {
  free: { dailyPlays: null, dailyRequests: 3, favorites: 20, playlists: 0, playlistTracks: 0, downloads: false },
  pro: { dailyPlays: null, dailyRequests: 10, favorites: 100, playlists: 0, playlistTracks: 0, downloads: false },
  premium: { dailyPlays: null, dailyRequests: 30, favorites: 1000, playlists: 50, playlistTracks: 500, downloads: true },
};

const STREAM_TOKEN_TTL = 21_600;
const SEARCH_LIMIT = 30;
const FILE_PATH_TTL_MS = 30 * 60 * 1000;
const MAX_IDS_PER_REQUEST = 40;
const filePathCache = new Map();

class UserError extends Error {
  constructor(message, status = 400, code = "error") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// Прослушивание и поиск безлимитны для всех тарифов (dailyPlays всегда null).
function limitsFor(env, plan) {
  return { ...(LIMITS[plan] || LIMITS.free) };
}

function formatDate(lang, seconds) {
  return new Date(Number(seconds) * 1000).toLocaleDateString(LOCALES[lang] || LOCALES.ru);
}

function corsHeaders(request) {
  const origin = request.headers.get("Origin") || "*";
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Range",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}

function jsonResponse(request, data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders(request), "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

function textResponse(body, status = 200) {
  return new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
}

function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function toHex(buffer) {
  return Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, "0")).join("");
}

function toBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/g, "");
}

async function signHmac(keyBytes, data) {
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data)));
}

async function verifyInitData(initData, botToken) {
  if (typeof initData !== "string" || initData.length < 20 || initData.length > 12_000) return null;
  const params = new URLSearchParams(initData);
  const receivedHash = params.get("hash");
  if (!receivedHash || !/^[a-f0-9]{64}$/i.test(receivedHash)) return null;

  // Bot-token HMAC verification uses every received field except `hash`.
  const checkString = Array.from(params.entries())
    .filter(([key]) => key !== "hash")
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");

  const secret = await signHmac(new TextEncoder().encode("WebAppData"), botToken);
  const expectedHash = toHex(await signHmac(secret, checkString));
  if (!safeEqual(expectedHash.toLowerCase(), receivedHash.toLowerCase())) return null;

  const authDate = Number(params.get("auth_date"));
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(authDate) || authDate > now + 60 || now - authDate > INIT_DATA_MAX_AGE) return null;

  let user;
  try { user = JSON.parse(params.get("user") || "null"); } catch { return null; }
  if (!user || !Number.isSafeInteger(Number(user.id)) || Number(user.id) <= 0) return null;
  return { user, userId: String(user.id), authDate, startParam: params.get("start_param") || "" };
}

async function telegramApi(env, method, body = {}) {
  if (!env.BOT_TOKEN) throw new Error("BOT_TOKEN is not configured");
  const response = await fetch(`${PAYMENT_BOT_API}${env.BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.ok) {
    const description = result?.description || `Telegram API ${method} failed (${response.status})`;
    throw new Error(description);
  }
  return result.result;
}

// ==========================================
// ЯЗЫК ПОЛЬЗОВАТЕЛЯ
// ==========================================

async function getUserLang(env, userId, hint) {
  try {
    const row = await env.DB.prepare("SELECT lang FROM user_settings WHERE tg_user_id = ?").bind(String(userId)).first();
    if (LANGS.includes(row?.lang)) return row.lang;
  } catch (error) {
    console.error("Could not read language", error?.message);
  }
  return normalizeLang(hint);
}

async function saveUserLang(env, userId, lang, overwrite) {
  const sql = overwrite
    ? "INSERT INTO user_settings (tg_user_id, lang, updated_at) VALUES (?, ?, ?) ON CONFLICT(tg_user_id) DO UPDATE SET lang = excluded.lang, updated_at = excluded.updated_at"
    : "INSERT OR IGNORE INTO user_settings (tg_user_id, lang, updated_at) VALUES (?, ?, ?)";
  await env.DB.prepare(sql).bind(String(userId), lang, Math.floor(Date.now() / 1000)).run();
}

// ==========================================
// ПЛАТЕЖИ И ПОДПИСКИ
// ==========================================

async function createInvoice(env, userId, planKey, lang) {
  const plan = PLANS[planKey];
  if (!plan) throw new UserError(tr(lang, "invoice.unknown"), 409, "invoice");

  const now = Math.floor(Date.now() / 1000);
  const current = await env.DB.prepare(
    "SELECT plan, status, expires_at, auto_renew FROM subscriptions WHERE tg_user_id = ?"
  ).bind(userId).first();
  if (current && current.status === "active" && Number(current.expires_at) > now) {
    throw new UserError(
      tr(lang, "invoice.existing", { plan: String(current.plan).toUpperCase(), date: formatDate(lang, current.expires_at) }),
      409,
      "invoice",
    );
  }

  const recent = await env.DB.prepare(
    "SELECT COUNT(*) AS total FROM orders WHERE tg_user_id = ? AND created_at > ?"
  ).bind(userId, now - 600).first();
  if (Number(recent?.total || 0) >= 5) throw new UserError(tr(lang, "invoice.toomany"), 409, "invoice");

  const previous = await env.DB.prepare(
    "SELECT order_id, invoice_url FROM orders WHERE tg_user_id = ? AND plan = ? AND status = 'pending' AND created_at > ? ORDER BY created_at DESC LIMIT 1"
  ).bind(userId, planKey, now - 600).first();
  if (previous?.invoice_url) return { invoiceUrl: previous.invoice_url, orderId: previous.order_id, plan: planKey, stars: plan.stars };

  const orderId = crypto.randomUUID().replaceAll("-", "");
  await env.DB.prepare(
    "INSERT INTO orders (order_id, tg_user_id, plan, amount, currency, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'XTR', 'pending', ?, ?)"
  ).bind(orderId, userId, planKey, plan.stars, now, now).run();

  try {
    const invoiceUrl = await telegramApi(env, "createInvoiceLink", {
      title: tr(lang, "invoice.title", { plan: plan.name }),
      description: tr(lang, "invoice.desc", { plan: plan.name }),
      payload: orderId,
      provider_token: "",
      currency: "XTR",
      prices: [{ label: tr(lang, "invoice.label", { plan: plan.name }), amount: plan.stars }],
      subscription_period: SUBSCRIPTION_PERIOD,
    });
    await env.DB.prepare("UPDATE orders SET invoice_url = ?, updated_at = ? WHERE order_id = ?")
      .bind(invoiceUrl, now, orderId).run();
    return { invoiceUrl, orderId, plan: planKey, stars: plan.stars };
  } catch (error) {
    await env.DB.prepare("UPDATE orders SET status = 'failed', updated_at = ? WHERE order_id = ?")
      .bind(Math.floor(Date.now() / 1000), orderId).run();
    throw error;
  }
}

async function getSubscription(env, userId) {
  const row = await env.DB.prepare(
    "SELECT plan, status, expires_at, auto_renew FROM subscriptions WHERE tg_user_id = ?"
  ).bind(userId).first();
  if (!row) return { active: false, plan: "free", expiresAt: null, autoRenew: false };
  const active = row.status === "active" && Number(row.expires_at) > Math.floor(Date.now() / 1000);
  return {
    active,
    plan: active ? row.plan : "free",
    expiresAt: active ? Number(row.expires_at) : null,
    autoRenew: active && Boolean(row.auto_renew),
  };
}

async function cancelSubscription(env, userId, lang) {
  const row = await env.DB.prepare(
    "SELECT plan, status, expires_at, auto_renew, subscription_charge_id FROM subscriptions WHERE tg_user_id = ?"
  ).bind(userId).first();
  if (!row || row.status !== "active" || Number(row.expires_at) <= Math.floor(Date.now() / 1000)) {
    return { ok: false, message: tr(lang, "sub.none") };
  }
  if (!row.subscription_charge_id) throw new UserError(tr(lang, "sub.nocharge"), 409, "subscription");
  await telegramApi(env, "editUserStarSubscription", {
    user_id: Number(userId),
    telegram_payment_charge_id: row.subscription_charge_id,
    is_canceled: true,
  });
  await env.DB.prepare("UPDATE subscriptions SET auto_renew = 0, updated_at = ? WHERE tg_user_id = ?")
    .bind(Math.floor(Date.now() / 1000), userId).run();
  return {
    ok: true,
    message: tr(lang, "sub.cancelled", { plan: String(row.plan).toUpperCase(), date: formatDate(lang, row.expires_at) }),
  };
}

async function answerPreCheckout(env, query) {
  if (isGiftPayload(query.invoice_payload)) return GF.answerPreCheckout(env, query);
  if (G.isPackPayload(query.invoice_payload)) return G.answerPackPreCheckout(env, query);
  const order = await env.DB.prepare(
    "SELECT tg_user_id, plan, amount, currency, status FROM orders WHERE order_id = ?"
  ).bind(query.invoice_payload || "").first();
  const valid = order
    && order.tg_user_id === String(query.from?.id)
    && query.currency === "XTR"
    && Number(query.total_amount) === Number(order.amount)
    && order.currency === "XTR"
    && order.status === "pending";
  if (valid) {
    await telegramApi(env, "answerPreCheckoutQuery", { pre_checkout_query_id: query.id, ok: true });
    return;
  }
  const lang = await getUserLang(env, query.from?.id, query.from?.language_code);
  await telegramApi(env, "answerPreCheckoutQuery", {
    pre_checkout_query_id: query.id,
    ok: false,
    error_message: tr(lang, "invoice.invalid"),
  });
}

async function recordSuccessfulPayment(env, message, updateId) {
  if (isGiftPayload(message.successful_payment?.invoice_payload)) return GF.recordPayment(env, message, updateId);
  if (G.isPackPayload(message.successful_payment?.invoice_payload)) return G.recordPackPayment(env, message, updateId);
  const payment = message.successful_payment;
  const userId = String(message.from?.id || "");
  const orderId = String(payment.invoice_payload || "");
  const order = await env.DB.prepare(
    "SELECT order_id, tg_user_id, plan, amount, currency FROM orders WHERE order_id = ?"
  ).bind(orderId).first();
  const chargeId = String(payment.telegram_payment_charge_id || "");
  const now = Math.floor(Date.now() / 1000);
  if (!order || !chargeId || order.tg_user_id !== userId || payment.currency !== "XTR" || Number(payment.total_amount) !== Number(order.amount)) {
    console.error("Unmatched successful_payment update", updateId, orderId, userId);
    const lang = await getUserLang(env, userId, message.from?.language_code);
    await telegramApi(env, "sendMessage", {
      chat_id: message.chat.id,
      text: tr(lang, "pay.unmatched", { support: tr(lang, "support") }),
    }).catch(() => {});
    return;
  }

  const existing = await env.DB.prepare(
    "SELECT subscription_charge_id FROM subscriptions WHERE tg_user_id = ?"
  ).bind(userId).first();
  const expiry = Number(payment.subscription_expiration_date) || (now + SUBSCRIPTION_PERIOD);
  const isFirst = payment.is_first_recurring === true || !existing?.subscription_charge_id;
  const subscriptionChargeId = isFirst ? chargeId : existing.subscription_charge_id;

  // D1 runs batch statements in one transaction. `changes()` gates the
  // subscription update on a newly inserted charge, so duplicate callbacks
  // cannot extend access twice.
  const writes = await env.DB.batch([
    env.DB.prepare(
      "INSERT OR IGNORE INTO payments (charge_id, order_id, tg_user_id, plan, amount, currency, paid_at, is_recurring, is_first_recurring, subscription_expires_at, update_id) VALUES (?, ?, ?, ?, ?, 'XTR', ?, ?, ?, ?, ?)"
    ).bind(chargeId, orderId, userId, order.plan, Number(payment.total_amount), now, payment.is_recurring ? 1 : 0, payment.is_first_recurring ? 1 : 0, expiry, updateId),
    env.DB.prepare(
      "INSERT INTO subscriptions (tg_user_id, plan, status, expires_at, auto_renew, subscription_charge_id, last_charge_id, updated_at) SELECT ?, ?, 'active', ?, 1, ?, ?, ? WHERE changes() = 1 ON CONFLICT(tg_user_id) DO UPDATE SET plan = excluded.plan, status = 'active', expires_at = excluded.expires_at, auto_renew = 1, subscription_charge_id = excluded.subscription_charge_id, last_charge_id = excluded.last_charge_id, updated_at = excluded.updated_at"
    ).bind(userId, order.plan, expiry, subscriptionChargeId, chargeId, now),
    env.DB.prepare("UPDATE orders SET status = 'paid', updated_at = ? WHERE order_id = ? AND changes() = 1")
      .bind(now, orderId),
  ]);
  if (!Number(writes?.[0]?.meta?.changes || 0)) return;

  const plan = PLANS[order.plan];
  const lang = await getUserLang(env, userId, message.from?.language_code);
  await telegramApi(env, "sendMessage", {
    chat_id: message.chat.id,
    text: tr(lang, "pay.ok", { plan: plan?.name || order.plan.toUpperCase(), date: formatDate(lang, expiry) }),
  }).catch(error => console.error("Could not send payment receipt message", error.message));
  // Награда пригласившему: только за первую оплату PREMIUM (не за автопродление), один раз на charge_id.
  if (order.plan === "premium" && isFirst) await G.rewardInviter(env, userId, chargeId, Number(payment.total_amount));
}

async function handleMessage(env, message) {
  if (!message?.from?.id || !message.chat?.id) return;
  if (message.audio || isAudioDocument(message)) {
    if (message.chat.type !== "private") return;
    if (isAdmin(env, message.from.id) && message.audio) await handleAdminAudio(env, message);
    else await handleUserAudio(env, message);
    return;
  }
  if (!message.text) return;
  const text = message.text.trim();
  const command = text.split(/\s+/, 1)[0].split("@")[0].toLowerCase();
  const userId = String(message.from.id);
  const isKnownCommand = ["/requests", "/terms", "/support", "/paysupport", "/cancel", "/plan", "/stop", "/notify"].includes(command);
  const startMatch = text.match(/^\/start(?:@\w+)?(?:\s+(.+))?$/i);
  if (!isKnownCommand && !startMatch) return;

  const lang = await getUserLang(env, userId, message.from.language_code);
  const send = (body, extra = {}) => telegramApi(env, "sendMessage", { chat_id: message.chat.id, text: body, ...extra });
  try {
    // Реферальная ссылка t.me/bot?start=r<id>: сначала привязка (пока пользователь ещё «новый»), потом учёт.
    const refMatch = startMatch && String(startMatch[1] || "").trim().match(/^r(\d{1,15})$/i);
    if (refMatch && message.chat.type === "private") await G.attachReferral(env, userId, refMatch[1]);
    await G.touchUser(env, message.from);
  } catch (error) {
    console.error("Growth bookkeeping failed", error?.message || "unknown");
  }

  if (command === "/requests") {
    if (isAdmin(env, userId)) await listOpenRequests(env, message.chat.id, lang);
    else await send(tr(lang, "admin.only"));
    return;
  }
  if (command === "/stop" || command === "/notify") {
    const on = command === "/notify";
    await E.setNotify(env, userId, on);
    await send(tr(lang, on ? "notify.on" : "notify.off"));
    return;
  }
  if (command === "/terms") {
    await send(tr(lang, "terms"));
    return;
  }
  if (command === "/support" || command === "/paysupport") {
    await send(tr(lang, "support"));
    return;
  }
  if (command === "/cancel") {
    const result = await cancelSubscription(env, userId, lang);
    await send(result.message);
    return;
  }
  if (command === "/plan") {
    const sub = await getSubscription(env, userId);
    await send(sub.active
      ? tr(lang, "plan.active", {
        plan: String(sub.plan).toUpperCase(),
        date: formatDate(lang, sub.expiresAt),
        renew: tr(lang, sub.autoRenew ? "renew.on" : "renew.off"),
      })
      : tr(lang, "plan.none"));
    return;
  }

  const payload = (startMatch[1] || "").trim().toLowerCase();
  const planKey = payload === "buy_pro" ? "pro" : payload === "buy_premium" ? "premium" : null;
  if (planKey) {
    try {
      const invoice = await createInvoice(env, userId, planKey, lang);
      await send(tr(lang, "start.buy", { plan: PLANS[planKey].name, stars: invoice.stars }), {
        reply_markup: { inline_keyboard: [[{ text: tr(lang, "start.pay", { stars: invoice.stars }), url: invoice.invoiceUrl }]] },
      });
    } catch (error) {
      await send(error instanceof UserError ? error.message : tr(lang, "invoice.failed"));
    }
    return;
  }
  await send(tr(lang, "start.text"), env.MINI_APP_URL ? {
    reply_markup: { inline_keyboard: [[{ text: tr(lang, "start.open"), web_app: { url: env.MINI_APP_URL } }]] },
  } : {});
}

// ==========================================
// МУЗЫКАЛЬНАЯ БИБЛИОТЕКА: канал → индекс → поиск → потоковое воспроизведение
// ==========================================

function normalizeText(value) {
  return String(value || "").toLowerCase().replaceAll("ё", "е").replace(/\s+/g, " ").trim();
}

function adminIds(env) {
  return String(env.ADMIN_IDS || "").split(",").map(value => value.trim()).filter(Boolean);
}

function isAdmin(env, userId) {
  return adminIds(env).includes(String(userId));
}

function isConfiguredChannel(env, chat) {
  const configured = String(env.CHANNEL_IDS || env.CHANNEL_ID || "").split(",").map(value => value.trim()).filter(Boolean);
  if (!configured.length) return true;
  return configured.some(channel => channel === String(chat?.id)
    || (Boolean(chat?.username) && channel.toLowerCase() === `@${chat.username}`.toLowerCase()));
}

function displayTrackName(track) {
  return track.performer ? `${track.performer} — ${track.title}` : track.title;
}

function parseId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

// Короткоживущая подпись для /api/stream и /api/cover: <audio> и <img> не умеют отправлять
// initData, поэтому ссылка подписывается токеном бота и действует несколько часов.
async function tokenKey(botToken) {
  return signHmac(new TextEncoder().encode("VKMUSICX stream v1"), botToken);
}

async function signToken(key, purpose, id, exp) {
  return `${exp}.${toBase64Url(await signHmac(key, `${purpose}.${id}.${exp}`))}`;
}

async function verifyToken(env, purpose, id, token) {
  const [expRaw, signature] = String(token || "").split(".");
  const exp = Number(expRaw);
  if (!Number.isSafeInteger(exp) || !signature || exp < Math.floor(Date.now() / 1000)) return false;
  const expected = await signToken(await tokenKey(env.BOT_TOKEN), purpose, id, exp);
  return safeEqual(expected, `${exp}.${signature}`);
}

const TRACK_COLUMNS = "id, title, performer, duration, (SELECT 1 FROM track_covers WHERE track_id = tracks.id) AS has_cover";

// Убираем из названия и исполнителя ссылки и @каналы (например, "T.me/MarsMusic_N1"), которые авторы вшивают в теги аудио.
export function cleanTrackText(value) {
  return String(value || "")
    .replace(/(?:https?:\/\/)?(?:www\.)?(?:t(?:elegram)?\.me|telegram\.dog)\/[^\s)\]}]*/gi, " ")
    .replace(/https?:\/\/[^\s)\]}]+|www\.[^\s)\]}]+/gi, " ")
    .replace(/(^|[\s(\[{|])@[\w]{3,}/g, "$1")
    .replace(/\(\s*\)|\[\s*\]|\{\s*\}/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s.,;:|/\\•·—–-]+|[\s.,;:|/\\•·—–-]+$/g, "")
    .trim();
}

async function publicTracks(env, origin, rows) {
  const key = await tokenKey(env.BOT_TOKEN);
  const exp = Math.floor(Date.now() / 1000) + STREAM_TOKEN_TTL;
  const ids = rows.map(row => Number(row.id)).filter(Boolean);
  const hidden = new Set();
  if (ids.length && env.DB) {
    const found = await env.DB.prepare(`SELECT id FROM tracks WHERE hidden = 1 AND id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all().catch(() => null);
    for (const row of found?.results || []) hidden.add(Number(row.id));
  }
  return Promise.all(rows.filter(row => !hidden.has(Number(row.id))).map(async row => ({
    id: Number(row.id),
    title: cleanTrackText(row.title) || "Untitled",
    performer: cleanTrackText(row.performer),
    duration: Number(row.duration) || 0,
    coverUrl: `${origin}/api/cover?id=${row.id}&t=${await signToken(key, "cover", row.id, exp)}`,
  })));
}

async function searchTracks(env, rawQuery, limit = SEARCH_LIMIT, offset = 0) {
  const words = normalizeText(rawQuery).slice(0, 100).split(" ").filter(Boolean).slice(0, 6);
  let result;
  if (!words.length) {
    result = await env.DB.prepare(`SELECT ${TRACK_COLUMNS} FROM tracks WHERE hidden = 0 ORDER BY added_at DESC, id DESC LIMIT ? OFFSET ?`)
      .bind(limit, offset).all();
  } else {
    // Каждое слово ищем в нескольких написаниях (кириллица ↔ латиница), слова между собой — через AND.
    const groups = words.map(word => queryVariants(word).map(variant => `%${variant.replace(/[\\%_]/g, match => `\\${match}`)}%`));
    const where = groups.map(group => group.length === 1
      ? "search_text LIKE ? ESCAPE '\\'"
      : `(${group.map(() => "search_text LIKE ? ESCAPE '\\'").join(" OR ")})`).join(" AND ");
    const patterns = groups.flat();
    result = await env.DB.prepare(`SELECT ${TRACK_COLUMNS} FROM tracks WHERE hidden = 0 AND ${where} ORDER BY added_at DESC, id DESC LIMIT ? OFFSET ?`)
      .bind(...patterns, limit, offset).all();
  }
  return result?.results || [];
}

async function getTelegramFilePath(env, fileId) {
  const cached = filePathCache.get(fileId);
  if (cached && cached.until > Date.now()) return cached.path;
  const file = await telegramApi(env, "getFile", { file_id: fileId });
  if (!file?.file_path) throw new Error("Telegram did not return file_path");
  filePathCache.set(fileId, { path: file.file_path, until: Date.now() + FILE_PATH_TTL_MS });
  if (filePathCache.size > 500) filePathCache.delete(filePathCache.keys().next().value);
  return file.file_path;
}

async function fetchTelegramFile(env, fileId, range) {
  let upstream;
  for (let attempt = 0; attempt < 2; attempt++) {
    const filePath = await getTelegramFilePath(env, fileId);
    upstream = await fetch(`${TELEGRAM_FILE_API}${env.BOT_TOKEN}/${filePath}`, range ? { headers: { Range: range } } : {});
    if (upstream.ok || upstream.status === 416) return upstream;
    filePathCache.delete(fileId);
  }
  return upstream;
}

async function handleStream(request, env, url) {
  if (!env.BOT_TOKEN || !env.DB) return textResponse("Service is not configured", 503);
  const id = parseId(url.searchParams.get("id"));
  if (!id || !(await verifyToken(env, "stream", id, url.searchParams.get("t")))) return textResponse("Forbidden", 403);
  const track = await env.DB.prepare("SELECT file_id, mime_type FROM tracks WHERE id = ? AND hidden = 0").bind(id).first();
  if (!track) return textResponse("Track not found", 404);

  let upstream;
  try {
    upstream = await fetchTelegramFile(env, track.file_id, request.headers.get("Range"));
  } catch (error) {
    if (/too big/i.test(String(error?.message))) return textResponse("File is too large (Telegram Bot API limit is 20 MB)", 413);
    throw error;
  }
  if (!upstream.ok && upstream.status !== 416) return textResponse("Could not fetch the audio file", 502);

  const headers = new Headers(corsHeaders(request));
  headers.set("Content-Type", track.mime_type || "audio/mpeg");
  headers.set("Accept-Ranges", "bytes");
  headers.set("Cache-Control", "private, max-age=3600");
  headers.set("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges");
  for (const name of ["Content-Length", "Content-Range"]) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(upstream.body, { status: upstream.status, headers });
}

function validateExternalTarget(source, upstreamUrl, pageUrl) {
  try {
    const media = new URL(upstreamUrl);
    const page = new URL(pageUrl);
    if (media.protocol !== "https:" || page.protocol !== "https:" || media.username || media.password || page.username || page.password || media.search || media.hash || page.search || page.hash) return false;
    if (source === "ia") {
      const parts = decodeURIComponent(media.pathname).split("/").filter(Boolean);
      return media.hostname === "archive.org" && page.hostname === "archive.org" &&
        /^\/details\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}\/?$/.test(page.pathname) &&
        parts.length >= 3 && parts[0] === "download" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(parts[1]) &&
        parts.slice(2).every(part => part && part !== "." && part !== ".." && /^[\p{L}\p{N}._() -]+$/u.test(part)) && /\.mp3$/i.test(parts.at(-1));
    }
    if (source === "ccmixter") {
      return media.hostname === "ccmixter.org" && page.hostname === "ccmixter.org" &&
        /^\/content\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.() -]+\.mp3$/i.test(decodeURIComponent(media.pathname)) &&
        /^\/files\/[A-Za-z0-9_.-]+\/\d+\/?$/.test(page.pathname);
    }
    if (source === "audius") return isAudiusStreamUrl(upstreamUrl) && isAudiusPageUrl(pageUrl);
    return false;
  } catch { return false; }
}

async function createExternalStreamUrl(env, origin, source, upstreamUrl, pageUrl) {
  if (!validateExternalTarget(source, upstreamUrl, pageUrl)) throw new UserError("Invalid audio source", 400, "invalid_source");
  const payload = `${source}\n${upstreamUrl}\n${pageUrl}`;
  const exp = Math.floor(Date.now() / 1000) + STREAM_TOKEN_TTL;
  const token = await signToken(await tokenKey(env.BOT_TOKEN), "external-stream", payload, exp);
  const link = new URL("/api/external-stream", origin);
  link.searchParams.set("source", source);
  link.searchParams.set("url", upstreamUrl);
  link.searchParams.set("page", pageUrl);
  link.searchParams.set("t", token);
  return link.toString();
}

async function createExternalSourceProof(env, source, upstreamUrl, pageUrl) {
  const payload = `${source}\n${upstreamUrl}\n${pageUrl}`;
  const exp = Math.floor(Date.now() / 1000) + 30 * 86_400;
  return signToken(await tokenKey(env.BOT_TOKEN), "external-proof", payload, exp);
}

async function handleExternalStream(request, env, url) {
  if (!env.BOT_TOKEN) return textResponse("Service is not configured", 503);
  const source = url.searchParams.get("source") || "";
  const upstreamUrl = url.searchParams.get("url") || "";
  const pageUrl = url.searchParams.get("page") || "";
  if (!validateExternalTarget(source, upstreamUrl, pageUrl)) return textResponse("Forbidden", 403);
  const payload = `${source}\n${upstreamUrl}\n${pageUrl}`;
  if (!(await verifyToken(env, "external-stream", payload, url.searchParams.get("t")))) return textResponse("Forbidden", 403);

  const headersIn = new Headers({ Accept: "audio/mpeg" });
  const range = request.headers.get("Range");
  if (range) headersIn.set("Range", range);
  let upstream;
  try {
    if (source === "audius") {
      upstream = await fetchAudiusStream({
        upstreamUrl,
        method: request.method,
        range,
        apiKey: env.AUDIUS_API_KEY,
        bearerToken: env.AUDIUS_API_BEARER_TOKEN,
      });
    } else {
      if (source === "ccmixter") headersIn.set("Referer", pageUrl);
      upstream = await fetch(upstreamUrl, { method: request.method, headers: headersIn, redirect: "manual", signal: AbortSignal.timeout(12_000) });
    }
  } catch {
    return textResponse("Audio source unavailable", 502);
  }
  const mediaType = (upstream.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
  if (![200, 206, 416].includes(upstream.status) || (upstream.status !== 416 && !(mediaType.startsWith("audio/") || mediaType === "application/octet-stream"))) {
    try { await upstream.body?.cancel(); } catch { /* ignored */ }
    return textResponse("Audio source unavailable", 502);
  }
  const headers = new Headers(corsHeaders(request));
  headers.set("Content-Type", mediaType.startsWith("audio/") ? mediaType : "audio/mpeg");
  headers.set("Accept-Ranges", upstream.headers.get("Accept-Ranges") || "bytes");
  headers.set("Cache-Control", source === "audius" ? "no-store" : "private, max-age=300");
  headers.set("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges");
  for (const name of ["Content-Length", "Content-Range"]) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(request.method === "HEAD" ? null : upstream.body, { status: upstream.status, headers });
}

async function handleCover(request, env, url) {
  if (!env.BOT_TOKEN || !env.DB) return textResponse("Service is not configured", 503);
  const id = parseId(url.searchParams.get("id"));
  if (!id || !(await verifyToken(env, "cover", id, url.searchParams.get("t")))) return textResponse("Forbidden", 403);
  const imageHeaders = contentType => {
    const headers = new Headers(corsHeaders(request));
    headers.set("Content-Type", contentType || "image/jpeg");
    headers.set("Cache-Control", "private, max-age=86400");
    return headers;
  };
  // 1) Обложка из каталога Deezer/iTunes (в хорошем качестве); ищем один раз и кэшируем ссылку.
  try {
    let ext = await env.DB.prepare("SELECT url, checked_at FROM track_cover_ext WHERE track_id = ?").bind(id).first();
    const now = Math.floor(Date.now() / 1000);
    if (!ext || (!ext.url && now - Number(ext.checked_at) > 30 * 86_400)) {
      const track = await env.DB.prepare("SELECT title, performer FROM tracks WHERE id = ? AND hidden = 0").bind(id).first();
      if (track) {
        const found = await findCoverUrl(cleanTrackText(track.performer), cleanTrackText(track.title));
        if (!found.error) {
          await env.DB.prepare("INSERT OR REPLACE INTO track_cover_ext (track_id, url, checked_at) VALUES (?, ?, ?)").bind(id, found.url, now).run();
          ext = { url: found.url };
        }
      }
    }
    if (ext?.url && isAllowedCoverUrl(ext.url)) {
      const image = await fetch(ext.url);
      if (image.ok) return new Response(image.body, { status: 200, headers: imageHeaders(image.headers.get("Content-Type")) });
    }
  } catch (error) {
    console.error("Cover lookup failed", error?.message);
  }
  // 2) Запасной вариант — миниатюра из Telegram.
  const cover = await env.DB.prepare("SELECT thumb_file_id FROM track_covers WHERE track_id = ?").bind(id).first();
  if (!cover) return textResponse("No cover", 404);
  const upstream = await fetchTelegramFile(env, cover.thumb_file_id, null);
  if (!upstream.ok) return textResponse("Could not fetch the cover", 502);
  return new Response(upstream.body, { status: 200, headers: imageHeaders(upstream.headers.get("Content-Type")) });
}

function trackFromMessage(message) {
  const audio = message?.audio;
  if (!audio?.file_id || !audio?.file_unique_id) return null;
  const performer = cleanTrackText(audio.performer).slice(0, 200);
  const fromFileName = cleanTrackText(String(audio.file_name || "").replace(/\.[^.]+$/, "").replaceAll("_", " "));
  const title = cleanTrackText(audio.title || fromFileName || "Untitled").slice(0, 200) || "Untitled";
  return {
    fileId: audio.file_id,
    fileUniqueId: audio.file_unique_id,
    title,
    performer,
    duration: Number(audio.duration) || 0,
    fileSize: Number(audio.file_size) || null,
    mimeType: audio.mime_type || null,
    searchText: normalizeText(`${performer} ${title} ${fromFileName}`),
    channelId: message.chat?.id === undefined ? null : String(message.chat.id),
    messageId: Number(message.message_id) || null,
    thumbFileId: audio.thumbnail?.file_id || audio.thumb?.file_id || null,
  };
}

async function findTwinTrack(env, track) {
  const title = normalizeText(track.title);
  const performer = normalizeText(track.performer);
  if (!title || !performer || !track.duration) return null;
  const rows = (await env.DB.prepare(
    "SELECT id, title, performer FROM tracks WHERE duration BETWEEN ? AND ? AND search_text LIKE ? ESCAPE '\\' LIMIT 20"
  ).bind(track.duration - 3, track.duration + 3, `%${title.replace(/[\\%_]/g, "\\$&")}%`).all()).results || [];
  const twin = rows.find(row => normalizeText(row.title) === title && normalizeText(row.performer) === performer);
  return twin ? Number(twin.id) : null;
}

async function indexTrack(env, message) {
  const track = trackFromMessage(message);
  if (!track) return { track: null, created: false };
  // Тот же трек, перезалитый другим файлом (другой file_unique_id): совпали название, исполнитель и длительность ±3 с.
  const twin = await findTwinTrack(env, track);
  if (twin) return { track: { ...track, id: twin }, created: false, duplicate: true };
  const result = await env.DB.prepare(
    "INSERT OR IGNORE INTO tracks (file_unique_id, file_id, title, performer, duration, file_size, mime_type, search_text, channel_id, message_id, added_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(track.fileUniqueId, track.fileId, track.title, track.performer, track.duration, track.fileSize, track.mimeType, track.searchText, track.channelId, track.messageId, Math.floor(Date.now() / 1000)).run();
  if (!Number(result?.meta?.changes || 0)) return { track, created: false };
  track.id = Number(result.meta.last_row_id) || null;
  if (track.id) {
    for (const tag of parseTags(message.caption)) {
      await env.DB.prepare("INSERT OR IGNORE INTO track_tags (track_id, tag) VALUES (?, ?)").bind(track.id, tag).run()
        .catch(error => console.error("Could not save tag", error?.message));
    }
  }
  if (track.id && track.thumbFileId) {
    await env.DB.prepare("INSERT OR IGNORE INTO track_covers (track_id, thumb_file_id) VALUES (?, ?)")
      .bind(track.id, track.thumbFileId).run()
      .catch(error => console.error("Could not save cover", error?.message));
  }
  await fulfilRequests(env, track).catch(error => console.error("Could not fulfil requests", error?.message));
  return { track, created: true };
}

// Когда в библиотеке появляется трек, совпадающий с открытым запросом, закрываем запрос и сообщаем пользователю.
async function fulfilRequests(env, track) {
  const open = await env.DB.prepare(
    "SELECT id, tg_user_id, query, norm_query FROM music_requests WHERE status = 'open' ORDER BY id DESC LIMIT 200"
  ).all();
  for (const request of open?.results || []) {
    const words = String(request.norm_query).split(" ").filter(Boolean);
    if (!words.length || !words.every(word => track.searchText.includes(word))) continue;
    const update = await env.DB.prepare(
      "UPDATE music_requests SET status = 'done', track_id = ?, fulfilled_at = ? WHERE id = ? AND status = 'open'"
    ).bind(track.id, Math.floor(Date.now() / 1000), request.id).run();
    if (!Number(update?.meta?.changes || 0)) continue;
    const lang = await getUserLang(env, request.tg_user_id, null);
    await telegramApi(env, "sendMessage", {
      chat_id: Number(request.tg_user_id),
      text: tr(lang, "req.fulfilled", { query: request.query, track: displayTrackName(track) }),
      ...(env.MINI_APP_URL ? { reply_markup: { inline_keyboard: [[{ text: tr(lang, "start.open"), web_app: { url: env.MINI_APP_URL } }]] } } : {}),
    }).catch(() => {});
  }
}

async function createMusicRequest(env, auth, rawQuery, lang) {
  const query = String(rawQuery || "").replace(/\s+/g, " ").trim().slice(0, 150);
  const normalized = normalizeText(query);
  if (normalized.length < 2) throw new UserError(tr(lang, "api.query_short"), 400, "query_short");

  const now = Math.floor(Date.now() / 1000);
  const duplicate = await env.DB.prepare(
    "SELECT id FROM music_requests WHERE tg_user_id = ? AND norm_query = ? AND status = 'open'"
  ).bind(auth.userId, normalized).first();
  if (duplicate) return { ok: true, id: Number(duplicate.id), duplicate: true };

  const sub = await getSubscription(env, auth.userId);
  const limit = limitsFor(env, sub.active ? sub.plan : "free").dailyRequests;
  const recent = await env.DB.prepare(
    "SELECT COUNT(*) AS total FROM music_requests WHERE tg_user_id = ? AND created_at > ?"
  ).bind(auth.userId, now - 86_400).first();
  if (Number(recent?.total || 0) >= limit) {
    throw new UserError(tr(lang, "api.req_limit", { n: limit }), 429, "request_limit");
  }

  const inserted = await env.DB.prepare(
    "INSERT INTO music_requests (tg_user_id, query, norm_query, status, created_at) VALUES (?, ?, ?, 'open', ?)"
  ).bind(auth.userId, query, normalized, now).run();
  const id = Number(inserted?.meta?.last_row_id) || null;
  await saveUserLang(env, auth.userId, lang, false).catch(() => {});

  const who = [auth.user.first_name, auth.user.last_name].filter(Boolean).join(" ") || `id ${auth.userId}`;
  const handle = auth.user.username ? ` (@${auth.user.username})` : "";
  await Promise.allSettled(adminIds(env).map(async adminId => {
    const adminLang = await getUserLang(env, adminId, null);
    await telegramApi(env, "sendMessage", {
      chat_id: Number(adminId),
      text: tr(adminLang, "admin.request", {
        id: id ? ` #${id}` : "",
        priority: sub.active && sub.plan === "premium" ? tr(adminLang, "admin.priority") : "",
        query,
        who: `${who}${handle}`,
      }),
    });
  }));
  return { ok: true, id, duplicate: false };
}

async function handleChannelPost(env, post) {
  if (!post?.audio || !isConfiguredChannel(env, post.chat)) return;
  await indexTrack(env, post);
}

// Администратор присылает аудио боту в личку → бот публикует его в канале и индексирует.
async function handleAdminAudio(env, message) {
  const userId = String(message.from.id);
  if (!isAdmin(env, userId)) return;
  const lang = await getUserLang(env, userId, message.from.language_code);
  const reply = text => telegramApi(env, "sendMessage", { chat_id: message.chat.id, text });
  if (!env.CHANNEL_ID) {
    await reply(tr(lang, "admin.nochannel"));
    return;
  }
  const existing = await env.DB.prepare("SELECT id FROM tracks WHERE file_unique_id = ?")
    .bind(message.audio.file_unique_id || "").first();
  if (existing) {
    await reply(tr(lang, "admin.exists"));
    return;
  }
  // Подпись админа (например «#pop #love») переносим в канал — из неё берутся теги для настроений.
  const caption = String(message.caption || "").slice(0, 1000);
  const sent = await telegramApi(env, "sendAudio", { chat_id: env.CHANNEL_ID, audio: message.audio.file_id, ...(caption ? { caption } : {}) });
  const { track, created } = await indexTrack(env, sent?.caption || !caption ? sent : { ...sent, caption });
  await reply(created && track ? tr(lang, "admin.added", { track: displayTrackName(track) }) : tr(lang, "admin.published"));
}

const SUBMISSIONS_PER_DAY = 5;
const MAX_AUDIO_BYTES = 20 * 1024 * 1024;

function isAudioDocument(message) {
  return !message.audio && String(message.document?.mime_type || "").startsWith("audio/");
}

const submissionKeyboard = (lang, id) => ({
  inline_keyboard: [[
    { text: tr(lang, "song.btn_ok"), callback_data: `sa:${id}` },
    { text: tr(lang, "song.btn_no"), callback_data: `sr:${id}` },
  ]],
});

// Пользователь присылает аудио боту → заявка уходит администраторам на одобрение.
async function handleUserAudio(env, message) {
  const userId = String(message.from.id);
  const lang = await getUserLang(env, userId, message.from.language_code);
  // Запоминаем язык, чтобы позже (когда админ решит) написать пользователю на его языке.
  await saveUserLang(env, userId, lang, false).catch(() => {});
  const reply = text => telegramApi(env, "sendMessage", { chat_id: message.chat.id, text });
  if (!message.audio) {
    await reply(tr(lang, "song.use_audio"));
    return;
  }
  const audio = message.audio;
  if (!audio.file_id || !audio.file_unique_id) return;
  if (!env.CHANNEL_ID || !adminIds(env).length) {
    await reply(tr(lang, "song.unavailable"));
    return;
  }
  if (Number(audio.file_size) > MAX_AUDIO_BYTES) {
    await reply(tr(lang, "song.too_big"));
    return;
  }
  const inLibrary = await env.DB.prepare("SELECT id FROM tracks WHERE file_unique_id = ?").bind(audio.file_unique_id).first();
  if (inLibrary) {
    await reply(tr(lang, "song.exists"));
    return;
  }
  const pending = await env.DB.prepare("SELECT id FROM audio_submissions WHERE file_unique_id = ? AND status = 'pending'")
    .bind(audio.file_unique_id).first();
  if (pending) {
    await reply(tr(lang, "song.pending"));
    return;
  }
  const now = Math.floor(Date.now() / 1000);
  const recent = await env.DB.prepare("SELECT COUNT(*) AS total FROM audio_submissions WHERE tg_user_id = ? AND created_at > ?")
    .bind(userId, now - 86_400).first();
  if (Number(recent?.total || 0) >= SUBMISSIONS_PER_DAY) {
    await reply(tr(lang, "song.limit", { n: SUBMISSIONS_PER_DAY }));
    return;
  }

  const track = trackFromMessage(message);
  const inserted = await env.DB.prepare(
    "INSERT INTO audio_submissions (tg_user_id, chat_id, file_id, file_unique_id, title, performer, duration, file_size, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)"
  ).bind(userId, String(message.chat.id), audio.file_id, audio.file_unique_id, track.title, track.performer, track.duration, track.fileSize, now).run();
  const id = Number(inserted?.meta?.last_row_id);

  const who = [message.from.first_name, message.from.last_name].filter(Boolean).join(" ") || `id ${userId}`;
  const handle = message.from.username ? ` (@${message.from.username})` : "";
  const results = await Promise.allSettled(adminIds(env).map(async adminId => {
    const adminLang = await getUserLang(env, adminId, null);
    await telegramApi(env, "sendAudio", {
      chat_id: Number(adminId),
      audio: audio.file_id,
      caption: tr(adminLang, "song.admin_caption", { id, track: displayTrackName(track), who: `${who}${handle}` }).slice(0, 1000),
      reply_markup: submissionKeyboard(adminLang, id),
    });
  }));
  if (!results.some(item => item.status === "fulfilled")) {
    // Ни один админ не получил заявку (например, не открывал бота) — не оставляем «висеть».
    await env.DB.prepare("DELETE FROM audio_submissions WHERE id = ?").bind(id).run();
    await reply(tr(lang, "song.unavailable"));
    return;
  }
  await reply(tr(lang, "song.received"));
}

// Администратор нажал «Одобрить» / «Отклонить».
async function handleSubmissionDecision(env, query) {
  const answer = (text, alert = false) => telegramApi(env, "answerCallbackQuery", {
    callback_query_id: query.id, ...(text ? { text, show_alert: alert } : {}),
  }).catch(() => {});
  const match = /^s([ar]):(\d+)$/.exec(String(query.data || ""));
  if (!match) return answer();
  const adminId = String(query.from?.id || "");
  if (!isAdmin(env, adminId)) return answer();
  const lang = await getUserLang(env, adminId, query.from?.language_code);
  const approve = match[1] === "a";
  const id = Number(match[2]);

  const row = await env.DB.prepare(
    "SELECT id, tg_user_id, file_id, file_unique_id, title, performer, status FROM audio_submissions WHERE id = ?"
  ).bind(id).first();
  if (!row || row.status !== "pending") return answer(tr(lang, "song.already"), true);

  const label = displayTrackName({ title: row.title, performer: row.performer });
  const now = Math.floor(Date.now() / 1000);
  const userLang = await getUserLang(env, row.tg_user_id, null);
  const finish = async (text) => {
    // Убираем кнопки и пишем итог под сообщением, чтобы второй админ не нажал повторно.
    const chatId = query.message?.chat?.id;
    const messageId = query.message?.message_id;
    if (chatId && messageId) {
      await telegramApi(env, "editMessageCaption", { chat_id: chatId, message_id: messageId, caption: text.slice(0, 1000), reply_markup: { inline_keyboard: [] } }).catch(() => {});
    }
    await answer();
  };

  if (!approve) {
    const claimed = await env.DB.prepare(
      "UPDATE audio_submissions SET status = 'rejected', decided_by = ?, decided_at = ? WHERE id = ? AND status = 'pending'"
    ).bind(adminId, now, id).run();
    if (!Number(claimed?.meta?.changes || 0)) return answer(tr(lang, "song.already"), true);
    await telegramApi(env, "sendMessage", { chat_id: Number(row.tg_user_id), text: tr(userLang, "song.rejected", { track: label }) }).catch(() => {});
    return finish(tr(lang, "song.done_no", { track: label }));
  }

  if (!env.CHANNEL_ID) return answer(tr(lang, "admin.nochannel"), true);
  // Сначала «занимаем» заявку, чтобы двойное нажатие не опубликовало трек дважды.
  const claimed = await env.DB.prepare(
    "UPDATE audio_submissions SET status = 'approved', decided_by = ?, decided_at = ? WHERE id = ? AND status = 'pending'"
  ).bind(adminId, now, id).run();
  if (!Number(claimed?.meta?.changes || 0)) return answer(tr(lang, "song.already"), true);

  try {
    const exists = await env.DB.prepare("SELECT id FROM tracks WHERE file_unique_id = ?").bind(row.file_unique_id).first();
    let trackId = exists ? Number(exists.id) : null;
    if (!trackId) {
      const sent = await telegramApi(env, "sendAudio", { chat_id: env.CHANNEL_ID, audio: row.file_id });
      const { track } = await indexTrack(env, sent);
      trackId = track?.id || null;
      if (!trackId) {
        const again = await env.DB.prepare("SELECT id FROM tracks WHERE file_unique_id = ?").bind(sent?.audio?.file_unique_id || row.file_unique_id).first();
        trackId = again ? Number(again.id) : null;
      }
    }
    await env.DB.prepare("UPDATE audio_submissions SET track_id = ? WHERE id = ?").bind(trackId, id).run();
  } catch (error) {
    console.error("Could not publish approved track", error?.message);
    await env.DB.prepare("UPDATE audio_submissions SET status = 'pending', decided_by = NULL, decided_at = NULL WHERE id = ?").bind(id).run();
    return answer(tr(lang, "song.fail"), true);
  }
  await telegramApi(env, "sendMessage", {
    chat_id: Number(row.tg_user_id),
    text: tr(userLang, "song.approved", { track: label }),
    ...(env.MINI_APP_URL ? { reply_markup: { inline_keyboard: [[{ text: tr(userLang, "start.open"), web_app: { url: env.MINI_APP_URL } }]] } } : {}),
  }).catch(() => {});
  return finish(tr(lang, "song.done_ok", { track: label }));
}

async function listOpenRequests(env, chatId, lang) {
  // Запросы пользователей с активным PREMIUM показываются первыми.
  const now = Math.floor(Date.now() / 1000);
  const open = await env.DB.prepare(
    "SELECT r.id, r.query, (s.plan = 'premium') AS premium FROM music_requests r LEFT JOIN subscriptions s ON s.tg_user_id = r.tg_user_id AND s.status = 'active' AND s.expires_at > ? WHERE r.status = 'open' ORDER BY premium DESC, r.id ASC LIMIT 20"
  ).bind(now).all();
  const rows = open?.results || [];
  const text = rows.length
    ? `${tr(lang, "admin.requests", { n: rows.length })}\n\n${rows.map(row => `#${row.id}${row.premium ? " ⭐" : ""} — ${row.query}`).join("\n")}`
    : tr(lang, "admin.norequests");
  await telegramApi(env, "sendMessage", { chat_id: chatId, text });
}

// ==========================================
// API МИНИ-ПРИЛОЖЕНИЯ: аккаунт, воспроизведение, избранное, плейлисты, загрузки
// ==========================================

async function authenticateMiniApp(request, env) {
  const body = await request.json().catch(() => ({}));
  const fallbackLang = LANGS.includes(body?.lang) ? body.lang : "ru";
  if (!env.BOT_TOKEN || !env.DB) {
    return { response: jsonResponse(request, { error: tr(fallbackLang, "api.not_configured"), code: "not_configured" }, 503) };
  }
  const auth = await verifyInitData(body?.initData, env.BOT_TOKEN);
  if (!auth) {
    return { response: jsonResponse(request, { error: tr(fallbackLang, "api.bad_session"), code: "bad_session" }, 401) };
  }
  const lang = LANGS.includes(body.lang) ? body.lang : normalizeLang(auth.user.language_code);
  return { body, auth, lang };
}

async function currentPlan(env, userId) {
  const sub = await getSubscription(env, userId);
  // Бонусные дни (реклама, друзья, пакеты 7/90 дней) дают полный PREMIUM.
  const bonusUntil = await G.bonusUntil(env, userId);
  const plan = bonusUntil ? "premium" : sub.active ? sub.plan : "free";
  return { sub, plan, bonusUntil };
}

function requirePremium(limits, lang) {
  if (!limits.downloads) throw new UserError(tr(lang, "api.premium_required"), 403, "premium_required");
}

function publicLimits(limits) {
  return {
    dailyPlays: limits.dailyPlays,
    dailyRequests: limits.dailyRequests,
    favorites: limits.favorites,
    playlists: limits.playlists,
    playlistTracks: limits.playlistTracks,
    downloads: limits.downloads,
  };
}

const today = () => Math.floor(Date.now() / 86_400_000);

async function searchArchiveCached(query) {
  const key = new Request(`https://cache.internal/ia?q=${encodeURIComponent(String(query || "").toLowerCase().trim())}`);
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const hit = cache ? await cache.match(key).catch(() => null) : null;
  if (hit) return hit.json();
  const result = await searchArchive(query);
  if (cache && result.tracks.length) {
    await cache.put(key, new Response(JSON.stringify(result), { headers: { "Cache-Control": "max-age=3600", "Content-Type": "application/json" } })).catch(() => {});
  }
  return result;
}

async function searchYouTubeCached(env, query, exclude = "") {
  const cleanExclude = String(exclude || "").replace(/\s+/g, " ").trim().slice(0, 200);
  const key = new Request(`https://cache.internal/yt?q=${encodeURIComponent(String(query || "").toLowerCase().replace(/\s+/g, " ").trim().slice(0, 100))}&x=${encodeURIComponent(cleanExclude.toLowerCase())}`);
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const hit = cache ? await cache.match(key).catch(() => null) : null;
  if (hit) return hit.json();
  const result = await searchYouTube(query, env.YOUTUBE_API_KEY, fetch, { exclude: cleanExclude });
  // Кэш 6 часов: поиск стоит 100 единиц квоты из 10 000 в сутки.
  if (cache && result.tracks.length) {
    await cache.put(key, new Response(JSON.stringify(result), { headers: { "Cache-Control": "max-age=21600", "Content-Type": "application/json" } })).catch(() => {});
  }
  return result;
}

async function searchCcMixterCached(query) {
  const normalized = cleanQuery(query).toLowerCase();
  if (!normalized) return { query: "", tracks: [] };
  const key = new Request(`https://cache.internal/ccmixter?q=${encodeURIComponent(normalized)}`);
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const hit = cache ? await cache.match(key).catch(() => null) : null;
  if (hit) return hit.json();
  const result = await searchCcMixter(query);
  if (cache && result.tracks.length && !result.partial) {
    await cache.put(key, new Response(JSON.stringify(result), { headers: { "Cache-Control": "max-age=3600", "Content-Type": "application/json" } })).catch(() => {});
  }
  return result;
}

function normalizeDedupe(value) {
  return String(value || "").normalize("NFKD").toLowerCase().replaceAll("ё", "е").replace(/\p{M}/gu, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function deduplicateTracks(tracks) {
  const seen = new Set();
  const output = [];
  for (const track of tracks) {
    const title = normalizeDedupe(track.title);
    if (!title) continue;
    const artist = normalizeDedupe(track.performer);
    const key = `${title}|${artist}`;
    const fallbackKey = `${title}|${Math.round((Number(track.duration) || 0) / 5)}`;
    if (seen.has(key) || (artist && seen.has(fallbackKey))) continue;
    seen.add(key);
    if (track.duration) seen.add(fallbackKey);
    output.push(track);
  }
  return output;
}

async function searchAllSources(env, origin, rawQuery, rawOffset = 0) {
  const query = String(rawQuery || "").trim().slice(0, 100);
  const offset = query ? 0 : Math.max(0, Math.min(Number(rawOffset) || 0, 100_000));
  const results = await Promise.allSettled([
    searchTracks(env, query, SEARCH_LIMIT + 1, offset).then(rows => publicTracks(env, origin, rows)),
    offset === 0 ? searchAudius(query, env) : Promise.resolve({ skipped: true, tracks: [] }),
  ]);
  const localRows = results[0].status === "fulfilled" ? results[0].value : [];
  const localHasMore = localRows.length > SEARCH_LIMIT;
  const localPage = localRows.slice(0, SEARCH_LIMIT);
  const local = localPage.map(track => ({ ...track, source: "Bir oila" }));
  const external = [];
  const audius = results[1];
  const sources = {
    library: results[0].status === "fulfilled" ? "ok" : "error",
    audius: audius.status === "rejected" ? "error" : audius.value.skipped ? "skipped" : "ok",
  };
  if (audius.status === "fulfilled") {
    for (const track of audius.value.tracks || []) {
      const upstreamUrl = track.upstreamUrl;
      external.push({
        ...track,
        id: `${track.sourceKey}:${track.id.replace(/^audius:/, "")}`,
        upstreamUrl,
        external: true,
      });
    }
  }
  const tracks = deduplicateTracks([...local, ...external]).slice(0, SEARCH_LIMIT + 20);
  const authorizedTracks = await Promise.all(tracks.map(async track => {
    if (!track.external) return track;
    if (!validateExternalTarget(track.sourceKey, track.upstreamUrl, track.pageUrl)) return null;
    return { ...track, sourceProof: await createExternalSourceProof(env, track.sourceKey, track.upstreamUrl, track.pageUrl) };
  }));
  return { query, tracks: authorizedTracks.filter(Boolean), sources, hasMore: !query && localHasMore, nextOffset: offset + localPage.length };
}

async function handleExternalPlay(env, origin, body) {
  const source = String(body.source || "");
  const upstreamUrl = String(body.upstreamUrl || "");
  const pageUrl = String(body.pageUrl || "");
  if (!validateExternalTarget(source, upstreamUrl, pageUrl)) throw new UserError("Invalid audio source", 400, "invalid_source");
  const payload = `${source}\n${upstreamUrl}\n${pageUrl}`;
  if (!(await verifyToken(env, "external-proof", payload, body.sourceProof))) throw new UserError("Search result expired; search again", 403, "invalid_source_proof");
  return { streamUrl: await createExternalStreamUrl(env, origin, source, upstreamUrl, pageUrl) };
}

const GF = createGifts({ UserError, tr, telegramApi, getUserLang, grantPremiumDays: (...a) => G.grantPremiumDays(...a), bonusUntil: (...a) => G.bonusUntil(...a), formatDate, premiumPrice: (env, days) => (days === 30 ? PLANS.premium.stars : packPrices(env)[days]) });
const RC = createRecap({ UserError, tr, publicTracks, TRACK_COLUMNS, cleanTrackText });
const E = createEngage({ telegramApi, getUserLang, botText: tr });
const D = createDiscover({ publicTracks, TRACK_COLUMNS, getTasteTags: (env, userId) => E.getPrefs(env, userId).then(p => p.tags) });
const G = createGrowth({ UserError, tr, telegramApi, safeEqual, getUserLang, isAdmin, publicTracks, TRACK_COLUMNS, formatDate, today, cleanTrackText });

async function buildMe(env, auth, lang) {
  const { sub, plan, bonusUntil } = await currentPlan(env, auth.userId);
  const limits = limitsFor(env, plan);
  await saveUserLang(env, auth.userId, lang, false).catch(() => {});
  await G.touchUser(env, auth.user).catch(() => {});
  await recordActivity(env, auth.userId).catch(() => {});
  await GF.claimPending(env, auth.userId, auth.user?.username).catch(() => {});
  const [saved, requests, favorites] = await Promise.all([
    env.DB.prepare("SELECT lang FROM user_settings WHERE tg_user_id = ?").bind(auth.userId).first(),
    env.DB.prepare("SELECT COUNT(*) AS total FROM music_requests WHERE tg_user_id = ? AND created_at > ?")
      .bind(auth.userId, Math.floor(Date.now() / 1000) - 86_400).first(),
    env.DB.prepare("SELECT COUNT(*) AS total FROM favorites WHERE tg_user_id = ?").bind(auth.userId).first(),
  ]);
  return {
    plan,
    active: sub.active,
    expiresAt: sub.expiresAt,
    autoRenew: sub.autoRenew,
    userId: auth.userId,
    isAdmin: isAdmin(env, auth.userId),
    bonusUntil,
    firstOffer: await G.firstPurchaseOffer(env, auth.userId),
    newGifts: await GF.unseenCount(env, auth.userId).catch(() => 0),
    bannerPlacementId: env.CLEANADS_BANNER_PLACEMENT_ID || null,
    packs: { 7: { stars: packPrices(env)[7] }, 30: { stars: PLANS.premium.stars }, 90: { stars: packPrices(env)[90] } },
    lang: LANGS.includes(saved?.lang) ? saved.lang : lang,
    limits: publicLimits(limits),
    usage: {
      requestsToday: Number(requests?.total || 0),
      favorites: Number(favorites?.total || 0),
    },
  };
}

async function requireTrack(env, trackId, lang) {
  const id = parseId(trackId);
  const track = id ? await env.DB.prepare("SELECT id FROM tracks WHERE id = ? AND hidden = 0").bind(id).first() : null;
  if (!track) throw new UserError(tr(lang, "api.track_not_found"), 404, "not_found");
  return id;
}

async function streamUrlFor(env, origin, trackId) {
  const exp = Math.floor(Date.now() / 1000) + STREAM_TOKEN_TTL;
  return `${origin}/api/stream?id=${trackId}&t=${await signToken(await tokenKey(env.BOT_TOKEN), "stream", trackId, exp)}`;
}

// Выдаёт ссылку на воспроизведение. Ограничений на количество прослушиваний нет.
async function authorizePlay(env, origin, auth, trackIdRaw, lang) {
  const trackId = await requireTrack(env, trackIdRaw, lang);
  await G.recordListenStart(env, auth.userId, trackId).catch(error => console.error("listen log failed", error?.message));
  return { streamUrl: await streamUrlFor(env, origin, trackId), remaining: null };
}

async function handleFavorites(env, origin, auth, body, lang) {
  const { plan } = await currentPlan(env, auth.userId);
  const limits = limitsFor(env, plan);
  const action = String(body.action || "list");

  if (action === "add") {
    const trackId = await requireTrack(env, body.trackId, lang);
    const exists = await env.DB.prepare("SELECT 1 AS ok FROM favorites WHERE tg_user_id = ? AND track_id = ?")
      .bind(auth.userId, trackId).first();
    if (!exists) {
      const count = Number((await env.DB.prepare("SELECT COUNT(*) AS total FROM favorites WHERE tg_user_id = ?")
        .bind(auth.userId).first())?.total || 0);
      if (count >= limits.favorites) throw new UserError(tr(lang, "api.fav_limit", { n: limits.favorites }), 403, "fav_limit");
      await env.DB.prepare("INSERT OR IGNORE INTO favorites (tg_user_id, track_id, added_at) VALUES (?, ?, ?)")
        .bind(auth.userId, trackId, Math.floor(Date.now() / 1000)).run();
    }
    return { ok: true };
  }
  if (action === "remove") {
    const trackId = parseId(body.trackId);
    if (trackId) await env.DB.prepare("DELETE FROM favorites WHERE tg_user_id = ? AND track_id = ?").bind(auth.userId, trackId).run();
    return { ok: true };
  }

  const list = await env.DB.prepare(
    "SELECT t.id, t.title, t.performer, t.duration, (SELECT 1 FROM track_covers c WHERE c.track_id = t.id) AS has_cover FROM favorites f JOIN tracks t ON t.id = f.track_id WHERE f.tg_user_id = ? ORDER BY f.added_at DESC, t.id DESC LIMIT 200"
  ).bind(auth.userId).all();
  const ids = await env.DB.prepare("SELECT track_id FROM favorites WHERE tg_user_id = ? LIMIT 1000").bind(auth.userId).all();
  return {
    tracks: await publicTracks(env, origin, list?.results || []),
    ids: (ids?.results || []).map(row => Number(row.track_id)),
    limit: limits.favorites,
  };
}

async function ownedPlaylist(env, userId, playlistId, lang) {
  const id = parseId(playlistId);
  const playlist = id
    ? await env.DB.prepare("SELECT id, name FROM playlists WHERE id = ? AND tg_user_id = ?").bind(id, userId).first()
    : null;
  if (!playlist) throw new UserError(tr(lang, "api.pl_not_found"), 404, "pl_not_found");
  return playlist;
}

async function handlePlaylists(env, origin, auth, body, lang) {
  const { plan } = await currentPlan(env, auth.userId);
  const limits = limitsFor(env, plan);
  const action = String(body.action || "list");
  if (!limits.downloads) {
    if (action === "list") return { locked: true, playlists: [] };
    requirePremium(limits, lang);
  }

  if (action === "list") {
    const rows = await env.DB.prepare(
      "SELECT p.id, p.name, (SELECT COUNT(*) FROM playlist_tracks pt WHERE pt.playlist_id = p.id) AS total FROM playlists p WHERE p.tg_user_id = ? ORDER BY p.id DESC LIMIT 100"
    ).bind(auth.userId).all();
    return {
      locked: false,
      limit: limits.playlists,
      playlists: (rows?.results || []).map(row => ({ id: Number(row.id), name: row.name, count: Number(row.total) || 0 })),
    };
  }
  if (action === "create") {
    const name = String(body.name || "").replace(/\s+/g, " ").trim().slice(0, 60);
    if (!name) throw new UserError(tr(lang, "api.pl_name"), 400, "pl_name");
    const count = Number((await env.DB.prepare("SELECT COUNT(*) AS total FROM playlists WHERE tg_user_id = ?")
      .bind(auth.userId).first())?.total || 0);
    if (count >= limits.playlists) throw new UserError(tr(lang, "api.pl_limit", { n: limits.playlists }), 403, "pl_limit");
    const result = await env.DB.prepare("INSERT INTO playlists (tg_user_id, name, created_at) VALUES (?, ?, ?)")
      .bind(auth.userId, name, Math.floor(Date.now() / 1000)).run();
    return { playlist: { id: Number(result?.meta?.last_row_id) || null, name, count: 0 } };
  }

  const playlist = await ownedPlaylist(env, auth.userId, body.id, lang);
  if (action === "get") {
    const rows = await env.DB.prepare(
      "SELECT t.id, t.title, t.performer, t.duration, (SELECT 1 FROM track_covers c WHERE c.track_id = t.id) AS has_cover FROM playlist_tracks pt JOIN tracks t ON t.id = pt.track_id WHERE pt.playlist_id = ? ORDER BY pt.added_at DESC, t.id DESC LIMIT 500"
    ).bind(playlist.id).all();
    return { playlist: { id: Number(playlist.id), name: playlist.name }, tracks: await publicTracks(env, origin, rows?.results || []) };
  }
  if (action === "rename") {
    const name = String(body.name || "").replace(/\s+/g, " ").trim().slice(0, 60);
    if (!name) throw new UserError(tr(lang, "api.pl_name"), 400, "pl_name");
    await env.DB.prepare("UPDATE playlists SET name = ? WHERE id = ? AND tg_user_id = ?").bind(name, playlist.id, auth.userId).run();
    return { ok: true, name };
  }
  if (action === "delete") {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM playlist_tracks WHERE playlist_id = ?").bind(playlist.id),
      env.DB.prepare("DELETE FROM playlists WHERE id = ? AND tg_user_id = ?").bind(playlist.id, auth.userId),
    ]);
    return { ok: true };
  }
  if (action === "add") {
    const trackId = await requireTrack(env, body.trackId, lang);
    const count = Number((await env.DB.prepare("SELECT COUNT(*) AS total FROM playlist_tracks WHERE playlist_id = ?")
      .bind(playlist.id).first())?.total || 0);
    if (count >= limits.playlistTracks) throw new UserError(tr(lang, "api.pl_tracks_limit", { n: limits.playlistTracks }), 403, "pl_tracks_limit");
    const result = await env.DB.prepare("INSERT OR IGNORE INTO playlist_tracks (playlist_id, track_id, added_at) VALUES (?, ?, ?)")
      .bind(playlist.id, trackId, Math.floor(Date.now() / 1000)).run();
    return { ok: true, added: Number(result?.meta?.changes || 0) > 0 };
  }
  if (action === "remove") {
    const trackId = parseId(body.trackId);
    if (trackId) await env.DB.prepare("DELETE FROM playlist_tracks WHERE playlist_id = ? AND track_id = ?").bind(playlist.id, trackId).run();
    return { ok: true };
  }
  throw new UserError(tr(lang, "api.generic"), 400, "bad_action");
}

// ---------- Админ: управление треками, Premium в подарок, запросы, платежи ----------
const adminTrackName = row => ({ id: Number(row.id), title: row.title, performer: row.performer || "", hidden: Number(row.hidden) === 1 });

async function handleAdminTrack(env, body, lang) {
  const id = parseId(body.trackId);
  const row = id ? await env.DB.prepare("SELECT id, title, performer, hidden FROM tracks WHERE id = ?").bind(id).first() : null;
  if (!row) throw new UserError(tr(lang, "api.track_not_found"), 404, "not_found");
  const action = String(body.action || "get");
  if (action === "get") return { track: adminTrackName(row) };
  if (action === "hide" || action === "show") {
    await env.DB.prepare("UPDATE tracks SET hidden = ? WHERE id = ?").bind(action === "hide" ? 1 : 0, id).run();
    return { track: { ...adminTrackName(row), hidden: action === "hide" } };
  }
  if (action === "update") {
    const title = cleanTrackText(body.title).slice(0, 200);
    const performer = cleanTrackText(body.performer).slice(0, 200);
    if (!title) throw new UserError(tr(lang, "api.generic"), 400, "bad_title");
    await env.DB.prepare("UPDATE tracks SET title = ?, performer = ?, search_text = ? WHERE id = ?")
      .bind(title, performer, normalizeText(`${performer} ${title}`), id).run();
    return { track: { ...adminTrackName(row), title, performer } };
  }
  throw new UserError(tr(lang, "api.generic"), 400, "bad_action");
}

async function handleAdminGrant(env, body, lang) {
  const userId = String(body.userId || "").trim();
  const days = Math.floor(Number(body.days));
  if (!/^\d{1,15}$/.test(userId) || !(days >= 1 && days <= 365)) throw new UserError(tr(lang, "api.generic"), 400, "bad_grant");
  const known = await env.DB.prepare("SELECT 1 AS ok FROM app_users WHERE tg_user_id = ?").bind(userId).first();
  if (!known) throw new UserError(tr(lang, "api.generic"), 404, "unknown_user");
  // Таблица premium_grants принимает источники ads/referral/pack: подарки админа пишем как pack с префиксом admin:.
  const granted = await G.grantPremiumDays(env, userId, days, "pack", `admin:${Date.now()}:${crypto.randomUUID()}`);
  const until = await G.bonusUntil(env, userId);
  if (!granted) throw new UserError(tr(lang, "api.generic"), 500, "grant_failed");
  return { ok: true, until };
}

async function handleAdminRequests(env) {
  const rows = await env.DB.prepare(
    "SELECT norm_query AS q, MIN(query) AS query, COUNT(*) AS n, COUNT(DISTINCT tg_user_id) AS users FROM music_requests WHERE status = 'open' GROUP BY norm_query ORDER BY users DESC, n DESC, MAX(id) DESC LIMIT 50"
  ).all();
  return { requests: (rows.results || []).map(r => ({ query: r.query, users: Number(r.users), count: Number(r.n) })) };
}

async function handleAdminPayments(env) {
  const rows = await env.DB.prepare(
    `SELECT * FROM (
       SELECT p.paid_at AS at, p.tg_user_id AS uid, p.plan AS kind, p.amount AS amount, COALESCE(a.first_name, '') AS name, COALESCE(a.username, '') AS username FROM payments p LEFT JOIN app_users a ON a.tg_user_id = p.tg_user_id
       UNION ALL
       SELECT k.paid_at, k.tg_user_id, k.days || 'd', k.amount, COALESCE(a.first_name, ''), COALESCE(a.username, '') FROM pack_payments k LEFT JOIN app_users a ON a.tg_user_id = k.tg_user_id
     ) ORDER BY at DESC LIMIT 50`
  ).all();
  return { payments: (rows.results || []).map(r => ({ at: Number(r.at), userId: r.uid, name: r.name, username: r.username, kind: String(r.kind), amount: Number(r.amount) })) };
}

// ---------- Premium: итоги месяца и ссылка на плейлист ----------
async function handleRecap(env, origin, auth, lang) {
  const { plan } = await currentPlan(env, auth.userId);
  requirePremium(limitsFor(env, plan), lang);
  const since = Math.floor(Date.now() / 1000) - 30 * 86_400;
  const [total, tracks, artists] = await Promise.all([
    env.DB.prepare("SELECT COUNT(*) AS plays, COALESCE(SUM(seconds), 0) AS seconds FROM listen_events WHERE tg_user_id = ? AND played_at > ?").bind(auth.userId, since).first(),
    env.DB.prepare("SELECT track_id AS id, COUNT(*) AS n, MAX(id) AS last FROM listen_events WHERE tg_user_id = ? AND played_at > ? GROUP BY track_id ORDER BY n DESC, last DESC LIMIT 20").bind(auth.userId, since).all(),
    env.DB.prepare("SELECT t.performer AS name, COUNT(*) AS n FROM listen_events e JOIN tracks t ON t.id = e.track_id WHERE e.tg_user_id = ? AND e.played_at > ? AND t.performer <> '' AND t.hidden = 0 GROUP BY t.performer ORDER BY n DESC, t.performer LIMIT 5").bind(auth.userId, since).all(),
  ]);
  const counts = new Map((tracks.results || []).map(r => [Number(r.id), Number(r.n)]));
  const ids = [...counts.keys()];
  const found = ids.length
    ? (await env.DB.prepare(`SELECT ${TRACK_COLUMNS} FROM tracks WHERE hidden = 0 AND id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all()).results || []
    : [];
  const byId = new Map(found.map(r => [Number(r.id), r]));
  const ordered = ids.map(id => byId.get(id)).filter(Boolean).slice(0, 5);
  const pub = await publicTracks(env, origin, ordered);
  return {
    plays: Number(total?.plays || 0),
    seconds: Number(total?.seconds || 0),
    topTracks: pub.map(track => ({ ...track, plays: counts.get(track.id) || 0 })),
    topArtists: (artists.results || []).map(r => ({ name: cleanTrackText(r.name), plays: Number(r.n) })).filter(a => a.name),
  };
}

async function playlistShareSig(env, id) {
  const bytes = await signHmac(await tokenKey(env.BOT_TOKEN), `playlist-share.${id}`);
  return toBase64Url(bytes).slice(0, 12);
}

async function handlePlaylistShare(env, origin, auth, body, lang) {
  const { plan } = await currentPlan(env, auth.userId);
  requirePremium(limitsFor(env, plan), lang);
  const playlist = await ownedPlaylist(env, auth.userId, body.id, lang);
  return { code: `p${Number(playlist.id)}_${await playlistShareSig(env, Number(playlist.id))}` };
}

async function handlePlaylistShared(env, origin, body, lang) {
  const match = /^p(\d{1,12})_([A-Za-z0-9_-]{12})$/.exec(String(body.code || ""));
  const notFound = () => new UserError(tr(lang, "api.generic"), 404, "not_found");
  if (!match) throw notFound();
  const id = Number(match[1]);
  const expected = await playlistShareSig(env, id);
  if (expected !== match[2]) throw notFound();
  const playlist = await env.DB.prepare("SELECT id, name FROM playlists WHERE id = ?").bind(id).first();
  if (!playlist) throw notFound();
  const rows = await env.DB.prepare(
    "SELECT t.id, t.title, t.performer, t.duration, (SELECT 1 FROM track_covers c WHERE c.track_id = t.id) AS has_cover FROM playlist_tracks pt JOIN tracks t ON t.id = pt.track_id WHERE pt.playlist_id = ? ORDER BY pt.added_at DESC, t.id DESC LIMIT 500"
  ).bind(id).all();
  return { playlist: { name: playlist.name }, tracks: await publicTracks(env, origin, rows?.results || []) };
}

async function handleTracksByIds(env, origin, body) {
  const ids = [...new Set((Array.isArray(body.ids) ? body.ids : []).map(parseId).filter(Boolean))].slice(0, MAX_IDS_PER_REQUEST);
  if (!ids.length) return { tracks: [] };
  const rows = await env.DB.prepare(`SELECT ${TRACK_COLUMNS} FROM tracks WHERE id IN (${ids.map(() => "?").join(",")})`)
    .bind(...ids).all();
  const byId = new Map((rows?.results || []).map(row => [Number(row.id), row]));
  const ordered = ids.map(id => byId.get(id)).filter(Boolean);
  return { tracks: await publicTracks(env, origin, ordered) };
}

async function handleDownload(env, origin, auth, body, lang) {
  const { plan } = await currentPlan(env, auth.userId);
  requirePremium(limitsFor(env, plan), lang);
  const trackId = await requireTrack(env, body.trackId, lang);
  const row = await env.DB.prepare(
    `SELECT ${TRACK_COLUMNS}, file_size, mime_type FROM tracks WHERE id = ?`
  ).bind(trackId).first();
  const [track] = await publicTracks(env, origin, [row]);
  return { track, size: Number(row.file_size) || null, mimeType: row.mime_type || "audio/mpeg", streamUrl: await streamUrlFor(env, origin, trackId) };
}

async function handleMiniAppApi(request, env, url) {
  const { response, body, auth, lang } = await authenticateMiniApp(request, env);
  if (response) return response;
  const origin = url.origin;
  const reply = data => jsonResponse(request, data);

  switch (url.pathname) {
    case "/api/me": {
      // start_param comes from Telegram's signed initData; attach before buildMe marks this user known.
      const refMatch = /^r(\d{1,15})$/i.exec(auth.startParam);
      if (refMatch) await G.attachReferral(env, auth.userId, refMatch[1]).catch(error => console.error("Mini App referral attribution failed", error?.message || "unknown"));
      return reply(await buildMe(env, auth, lang));
    }
    case "/api/settings": {
      const chosen = LANGS.includes(body.lang) ? body.lang : null;
      if (!chosen) throw new UserError(tr(lang, "api.generic"), 400, "bad_lang");
      await saveUserLang(env, auth.userId, chosen, true);
      return reply({ ok: true, lang: chosen });
    }
    case "/api/prefs": {
      if (body.set) return reply(await E.setPrefs(env, auth.userId, { tags: body.tags, onboarded: body.onboarded, notify: body.notify }));
      return reply(await E.getPrefs(env, auth.userId));
    }
    case "/api/discover": return reply(await D.discover(env, origin, auth.userId, body));
    case "/api/admin/tags": {
      G.requireAdmin(env, auth.userId, lang);
      if (body.get) return reply({ tags: await D.getTags(env, Number(body.trackId)) });
      return reply(await D.setTags(env, body));
    }
    case "/api/ia/search": {
      // Дополнительный источник. Ошибка архива не ломает основной поиск: клиент просто покажет «ничего не найдено».
      try {
        return reply(await searchArchiveCached(body.query));
      } catch (error) {
        console.error("Internet Archive search failed", error?.message || "unknown");
        return jsonResponse(request, { error: tr(lang, "api.ia_failed"), code: "ia_failed" }, 502);
      }
    }
    case "/api/yt/search": {
      try {
        return reply(await searchYouTubeCached(env, body.query, body.exclude));
      } catch (error) {
        if (error instanceof YouTubeError) return jsonResponse(request, { error: error.code, code: error.code }, error.status);
        console.error("YouTube search failed", error?.message || "unknown");
        return jsonResponse(request, { error: "yt_unavailable", code: "yt_unavailable" }, 502);
      }
    }
    case "/api/search": return reply(await searchAllSources(env, origin, body.query, body.offset));
    case "/api/external/play": return reply(await handleExternalPlay(env, origin, body));
    case "/api/tracks": return reply(await handleTracksByIds(env, origin, body));
    case "/api/play": return reply(await authorizePlay(env, origin, auth, body.trackId, lang));
    case "/api/download": return reply(await handleDownload(env, origin, auth, body, lang));
    case "/api/favorites": return reply(await handleFavorites(env, origin, auth, body, lang));
    case "/api/playlists": return reply(await handlePlaylists(env, origin, auth, body, lang));
    case "/api/request": return reply(await createMusicRequest(env, auth, body.query, lang));
    case "/api/status": return reply(await getSubscription(env, auth.userId));
    case "/api/create-invoice": {
      try {
        return reply(await createInvoice(env, auth.userId, String(body.plan || "").toLowerCase(), lang));
      } catch (error) {
        const message = error instanceof UserError ? error.message : tr(lang, "invoice.failed");
        return jsonResponse(request, { error: message, code: "invoice" }, 409);
      }
    }
    case "/api/cancel": return reply(await cancelSubscription(env, auth.userId, lang));
    case "/api/pack-invoice": {
      try {
        return reply(await G.createPackInvoice(env, auth.userId, body.days, lang));
      } catch (error) {
        const message = error instanceof UserError ? error.message : tr(lang, "invoice.failed");
        return jsonResponse(request, { error: message, code: "invoice" }, 409);
      }
    }
    case "/api/listen": return reply(await G.addListenSeconds(env, auth.userId, body));
    case "/api/admin/track": G.requireAdmin(env, auth.userId, lang); return reply(await handleAdminTrack(env, body, lang));
    case "/api/admin/grant": G.requireAdmin(env, auth.userId, lang); return reply(await handleAdminGrant(env, body, lang));
    case "/api/admin/requests": G.requireAdmin(env, auth.userId, lang); return reply(await handleAdminRequests(env));
    case "/api/admin/payments": G.requireAdmin(env, auth.userId, lang); return reply(await handleAdminPayments(env));
    case "/api/recap": return reply(await handleRecap(env, origin, auth, lang));
    case "/api/playlist/share": return reply(await handlePlaylistShare(env, origin, auth, body, lang));
    case "/api/playlist/shared": return reply(await handlePlaylistShared(env, origin, body, lang));
    case "/api/stats": return reply(await G.userStats(env, origin, auth.userId));
    case "/api/referral": return reply(await G.referralInfo(env, auth.userId));
    case "/api/year": return reply(await RC.build(env, origin, auth.userId));
    case "/api/year/image": return reply(await RC.saveImage(env, origin, auth.userId, body, lang));
    case "/api/gifts": return reply({ ...GF.catalog(env), ...(await GF.mine(env, auth.userId)) });
    case "/api/gift/lookup": {
      const { name, user } = await GF.lookupUser(env, body.username);
      return reply({ valid: Boolean(name), found: Boolean(user), name: user?.firstName || "" });
    }
    case "/api/gift/invoice": return reply(await GF.createInvoice(env, auth.userId, body, lang));
    case "/api/gift/seen": return reply(await GF.markSeen(env, auth.userId));
    case "/api/gift/transfer": return reply(await GF.transfer(env, auth.userId, body, lang));
    case "/api/track": return reply(await trackEvent(env, auth.userId, body).catch(() => ({ ok: false })));
    case "/api/family": return reply({ streak: await streakInfo(env, auth.userId), referral: await G.referralInfo(env, auth.userId) });
    case "/api/streak/claim": {
      const result = await claimStreak(env, auth.userId, G.grantPremiumDays);
      return reply({ ...result, bonusUntil: await G.bonusUntil(env, auth.userId) });
    }
    case "/api/admin/trends": G.requireAdmin(env, auth.userId, lang); return reply(await adminTrends(env));
    case "/api/ads/status": await G.settleLateViews(env, auth.userId); return reply(await G.adsStatus(env, auth.userId));
    case "/api/ads/start": return reply(await G.adsStart(env, auth.userId, lang));
    case "/api/ads/complete": return reply(await G.adsComplete(env, auth.userId, body.viewId, lang));
    case "/api/ads/feed": {
      const { plan } = await currentPlan(env, auth.userId);
      return reply(plan === "free" ? await G.adsFeed(env) : { ad: null });
    }
    case "/api/ads/event": return reply(await G.adsEvent(env, body));
    case "/api/admin/stats": G.requireAdmin(env, auth.userId, lang); return reply(await G.adminStats(env));
    case "/api/admin/premium": G.requireAdmin(env, auth.userId, lang); return reply(await G.adminPremiumList(env));
    case "/api/admin/ads": G.requireAdmin(env, auth.userId, lang); return reply(await G.adminAds(env, body, lang));
    default: return jsonResponse(request, { error: tr(lang, "api.not_found") }, 404);
  }
}

const MINI_APP_ROUTES = new Set([
  "/api/me", "/api/settings", "/api/prefs", "/api/search", "/api/ia/search", "/api/yt/search", "/api/discover", "/api/admin/tags", "/api/external/play", "/api/tracks", "/api/play", "/api/download",
  "/api/favorites", "/api/playlists", "/api/request", "/api/status", "/api/create-invoice", "/api/cancel",
  "/api/pack-invoice", "/api/listen", "/api/stats", "/api/referral", "/api/track", "/api/family", "/api/year", "/api/year/image", "/api/gifts", "/api/gift/lookup", "/api/gift/invoice", "/api/gift/seen", "/api/gift/transfer", "/api/streak/claim", "/api/admin/trends",
  "/api/ads/status", "/api/ads/start", "/api/ads/complete", "/api/ads/feed", "/api/ads/event",
  "/api/admin/stats", "/api/admin/premium", "/api/admin/ads", "/api/admin/track", "/api/admin/grant", "/api/admin/requests", "/api/admin/payments", "/api/recap", "/api/playlist/share", "/api/playlist/shared",
]);

async function deriveWebhookSecret(botToken) {
  const digest = await signHmac(new TextEncoder().encode("VKMUSICX Telegram webhook v1"), botToken);
  let binary = "";
  for (const byte of digest) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/g, "");
}

function setupPage() {
  const html = `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Настройка Telegram Stars — VKMuzPremium</title>
  <style>
    body{font:16px system-ui;background:#09090d;color:#f6f6f8;max-width:680px;margin:40px auto;padding:20px}
    input,button{font:inherit;padding:12px;border-radius:10px;border:1px solid #444;background:#17171d;color:white}
    input[type=password]{width:min(95%,520px);display:block;margin:12px 0}
    button{cursor:pointer;margin:8px 8px 8px 0}
    button:disabled{opacity:.45;cursor:not-allowed}
    .warning{color:#ffd27a;line-height:1.5}
    pre{white-space:pre-wrap;word-break:break-word;background:#15151b;padding:14px;border-radius:10px}
  </style>
</head>
<body>
  <h1>Настройка webhook Telegram Stars</h1>
  <p>Эта страница не сохраняет токен в браузере и не отправляет его в чат. Токен передаётся только этому Worker через HTTPS. Сначала добавьте его в Cloudflare как секрет <b>BOT_TOKEN</b>.</p>
  <label for="token">Токен бота @VkMuzicXbot</label>
  <input id="token" type="password" autocomplete="off" spellcheck="false" placeholder="Токен от BotFather">
  <button id="inspect">Проверить текущий webhook</button>
  <p class="warning">Внимание: замена webhook может остановить прежний сервер бота и его функции. Сначала проверьте текущий адрес и убедитесь, что готовы переключить обработку обновлений.</p>
  <label><input id="confirm" type="checkbox"> Я согласен заменить webhook.</label><br>
  <button id="activate" disabled>Подключить webhook Stars</button>
  <pre id="result">Введите токен и сначала проверьте состояние webhook.</pre>
  <script>
    const token=document.getElementById('token'),out=document.getElementById('result'),confirmBox=document.getElementById('confirm'),activate=document.getElementById('activate');
    let inspected=false;
    async function call(path,method){
      const response=await fetch(path,{method,headers:{'Authorization':'Bearer '+token.value,'Content-Type':'application/json'},body:method==='POST'?JSON.stringify({confirm:true}):undefined,cache:'no-store'});
      const data=await response.json().catch(()=>({}));
      if(!response.ok)throw new Error(data.error||'Ошибка '+response.status);
      return data;
    }
    document.getElementById('inspect').onclick=async()=>{
      try{
        const d=await call('/_admin/webhook-info','GET');
        out.textContent='Текущий webhook: '+(d.url||'(не настроен)')+String.fromCharCode(10)+'Ожидают обработки: '+d.pending_update_count+(d.last_error_message?String.fromCharCode(10)+'Telegram сообщает об ошибке доставки. Проверьте настройки сервера.':'');
        inspected=true;activate.disabled=!confirmBox.checked;
      }catch(e){out.textContent='Не удалось проверить: '+e.message;inspected=false;activate.disabled=true;}
    };
    confirmBox.onchange=()=>{activate.disabled=!(inspected&&confirmBox.checked);};
    activate.onclick=async()=>{
      if(!inspected||!confirmBox.checked)return;
      activate.disabled=true;
      try{
        const d=await call('/_admin/set-webhook','POST');
        out.textContent='Webhook подключён: '+d.webhook_url+String.fromCharCode(10)+'Предыдущий адрес: '+(d.previous_url||'(не настроен)')+String.fromCharCode(10)+'Ожидали обработки: '+d.previous_pending_updates;
        token.value='';
      }catch(e){out.textContent='Не удалось подключить: '+e.message;activate.disabled=false;}
    };
  </script>
</body>
</html>`;
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" } });
}

function adminAuthorized(request, env) {
  const header = request.headers.get("Authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  return Boolean(env.BOT_TOKEN) && safeEqual(token, env.BOT_TOKEN);
}

async function handleAdmin(request, env, url) {
  if (!adminAuthorized(request, env)) return textResponse("Forbidden", 401);
  if (url.pathname === "/_admin/webhook-info" && request.method === "GET") {
    const info = await telegramApi(env, "getWebhookInfo", {});
    return Response.json({ url: info.url || "", pending_update_count: info.pending_update_count || 0, allowed_updates: info.allowed_updates || [], last_error_date: info.last_error_date || null, last_error_message: info.last_error_message || null });
  }
  if (url.pathname === "/_admin/set-webhook" && request.method === "POST") {
    const body = await request.json().catch(() => ({}));
    if (body.confirm !== true) return Response.json({ ok: false, error: "Explicit confirmation is required." }, { status: 400 });
    const previous = await telegramApi(env, "getWebhookInfo", {});
    const webhookUrl = `${url.origin}/telegram/webhook`;
    const result = await telegramApi(env, "setWebhook", {
      url: webhookUrl,
      secret_token: await deriveWebhookSecret(env.BOT_TOKEN),
      allowed_updates: ["message", "pre_checkout_query", "channel_post", "callback_query"],
      drop_pending_updates: false,
    });
    return Response.json({ ok: Boolean(result), webhook_url: webhookUrl, previous_url: previous.url || "", previous_pending_updates: previous.pending_update_count || 0 });
  }
  return textResponse("Not found", 404);
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(E.runNotifications(env).catch(error => console.error("Notifications failed", error?.message || "unknown")));
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(request) });

    try {
      if (url.pathname === "/health" && request.method === "GET") {
        const configured = Boolean(env.DB && env.BOT_TOKEN);
        if (url.searchParams.get("check") === "telegram" && configured) {
          const [dbCheck, bot, webhook] = await Promise.all([
            env.DB.prepare("SELECT 1 AS ok").first(),
            telegramApi(env, "getMe", {}),
            telegramApi(env, "getWebhookInfo", {}),
          ]);
          return jsonResponse(request, {
            ok: dbCheck?.ok === 1,
            service: "vkmuzpremium-stars-payments",
            configured,
            database: dbCheck?.ok === 1,
            botUsername: bot.username || null,
            webhookMatches: webhook.url === `${url.origin}/telegram/webhook`,
          });
        }
        return jsonResponse(request, { ok: true, service: "vkmuzpremium-stars-payments", configured });
      }
      if (url.pathname === "/setup" && request.method === "GET") return setupPage();
      if (url.pathname.startsWith("/_admin/")) return await handleAdmin(request, env, url);
      if (url.pathname === "/terms" && request.method === "GET") {
        const requested = url.searchParams.get("lang");
        return textResponse(tr(LANGS.includes(requested) ? requested : "ru", "terms"));
      }
      if (MINI_APP_ROUTES.has(url.pathname) && request.method === "POST") return await handleMiniAppApi(request, env, url);
      if (url.pathname === "/api/ads/reward" && request.method === "GET") {
        // Серверное уведомление от провайдера рекламы (адрес с секретом задаётся в кабинете провайдера).
        const ok = await G.adsProviderCallback(env, url);
        return textResponse(ok ? "ok" : "ignored", ok ? 200 : 403);
      }
      if (url.pathname === "/api/ads/cleanads" && request.method === "GET") {
        const ok = await G.cleanAdsCallback(env, url);
        return textResponse(ok ? "ok" : "ignored", ok ? 200 : 403);
      }
      if (url.pathname === "/api/stream" && (request.method === "GET" || request.method === "HEAD")) return await handleStream(request, env, url);
      if (url.pathname === "/api/external-stream" && (request.method === "GET" || request.method === "HEAD")) return await handleExternalStream(request, env, url);
      if (request.method === "GET" && /^\/year-card\/[0-9a-f]+\.jpg$/.test(url.pathname)) return await RC.serveImage(env, url.pathname.slice(11, -4));
      if (url.pathname === "/api/cover" && request.method === "GET") return await handleCover(request, env, url);
      if (url.pathname === "/telegram/webhook" && request.method === "POST") {
        const webhookSecret = env.BOT_TOKEN ? await deriveWebhookSecret(env.BOT_TOKEN) : "";
        if (!webhookSecret || !safeEqual(request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "", webhookSecret)) {
          return textResponse("Forbidden", 401);
        }
        const update = await request.json();
        const updateId = Number(update.update_id);
        if (Number.isSafeInteger(updateId)) {
          const seen = await env.DB.prepare("SELECT update_id FROM webhook_updates WHERE update_id = ?")
            .bind(updateId).first();
          if (seen) return textResponse("ok");
        }
        if (update.pre_checkout_query) await answerPreCheckout(env, update.pre_checkout_query);
        else if (update.message?.successful_payment) await recordSuccessfulPayment(env, update.message, updateId);
        else if (update.message) await handleMessage(env, update.message);
        else if (update.callback_query) await handleSubmissionDecision(env, update.callback_query);
        else if (update.channel_post) await handleChannelPost(env, update.channel_post);
        if (Number.isSafeInteger(updateId)) {
          await env.DB.prepare("INSERT OR IGNORE INTO webhook_updates (update_id, processed_at) VALUES (?, ?)")
            .bind(updateId, Math.floor(Date.now() / 1000)).run();
        }
        return textResponse("ok");
      }
      return jsonResponse(request, { error: tr("ru", "api.not_found") }, 404);
    } catch (error) {
      if (error instanceof UserError) return jsonResponse(request, { error: error.message, code: error.code }, error.status);
      console.error("Worker request failed", error?.message || "unknown error");
      if (url.pathname === "/telegram/webhook") return textResponse("Retry", 500);
      return jsonResponse(request, { error: tr("ru", "api.generic"), code: "server_error" }, 500);
    }
  },
};
