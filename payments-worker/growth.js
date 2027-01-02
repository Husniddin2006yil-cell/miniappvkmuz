// Рост и монетизация: бонусные дни Premium, рефералы, реклама, статистика, админ-панель, пакеты 7/90 дней.
// Модуль получает общие помощники из worker.js через createGrowth(deps), чтобы не было циклических импортов.

const DAY = 86_400;
const NO_CAP = 3_153_600_000; // 100 лет — «без ограничения»
export const AD_GOAL = 10;
export const AD_REWARD_DAYS = 7;
export const REFERRAL_DAYS = 15;
const PACK_DEFAULT_STARS = { 7: 89, 90: 749 };
const MAX_LISTEN_SECONDS_PER_CALL = 120;
const MAX_AD_STARTS_PER_DAY = 40;
const REFERRALS_PER_INVITER_PER_DAY = 30;

const intEnv = (value, fallback) => {
  const n = Number(value);
  return value !== undefined && value !== "" && Number.isInteger(n) && n >= 0 ? n : fallback;
};

export function packPrices(env) {
  return {
    7: intEnv(env.PACK7_STARS, PACK_DEFAULT_STARS[7]) || PACK_DEFAULT_STARS[7],
    90: intEnv(env.PACK90_STARS, PACK_DEFAULT_STARS[90]) || PACK_DEFAULT_STARS[90],
  };
}

const nowSec = () => Math.floor(Date.now() / 1000);
const isHttps = value => {
  try { return new URL(String(value)).protocol === "https:"; } catch { return false; }
};
const cleanId = value => (/^\d{1,15}$/.test(String(value)) ? String(value) : null);

export function createGrowth(deps) {
  const { UserError, tr, telegramApi, safeEqual, getUserLang, isAdmin, publicTracks, TRACK_COLUMNS, formatDate, today, cleanTrackText } = deps;

  // ---------- пользователи ----------
  async function touchUser(env, user) {
    const id = String(user.id);
    const now = nowSec();
    await env.DB.prepare(
      "INSERT INTO app_users (tg_user_id, first_name, username, first_seen, last_seen) VALUES (?, ?, ?, ?, ?) ON CONFLICT(tg_user_id) DO UPDATE SET last_seen = excluded.last_seen, first_name = excluded.first_name, username = excluded.username"
    ).bind(id, String(user.first_name || "").slice(0, 64), String(user.username || "").slice(0, 64), now, now).run();
  }

  // ---------- бонусные дни Premium ----------
  async function bonusUntil(env, userId) {
    const row = await env.DB.prepare("SELECT expires_at FROM bonus_premium WHERE tg_user_id = ?").bind(userId).first();
    return row && Number(row.expires_at) > nowSec() ? Number(row.expires_at) : null;
  }

  // Начисляет дни один раз на пару (source, ref). capDays ограничивает накопление (для рекламы).
  async function grantPremiumDays(env, userId, days, source, ref, { capDays = null } = {}) {
    const now = nowSec();
    const add = days * DAY;
    const cap = capDays === null ? NO_CAP : Math.max(add, capDays * DAY);
    const writes = await env.DB.batch([
      env.DB.prepare("INSERT OR IGNORE INTO premium_grants (tg_user_id, days, source, ref, created_at) VALUES (?, ?, ?, ?, ?)")
        .bind(userId, days, source, String(ref), now),
      env.DB.prepare(
        "INSERT INTO bonus_premium (tg_user_id, expires_at) SELECT ?, MIN(? + ?, ? + ?) WHERE changes() = 1 ON CONFLICT(tg_user_id) DO UPDATE SET expires_at = MIN(MAX(bonus_premium.expires_at, ?) + ?, MAX(bonus_premium.expires_at, ? + ?))"
      ).bind(userId, now, add, now, cap, now, add, now, cap),
    ]);
    return Number(writes?.[0]?.meta?.changes || 0) === 1;
  }

  // ---------- рефералы ----------
  async function attachReferral(env, inviteeId, inviterRaw) {
    const inviterId = cleanId(inviterRaw);
    if (!inviterId || inviterId === inviteeId) return false;
    const now = nowSec();
    const [known, inviter, recent] = await Promise.all([
      env.DB.prepare(
        "SELECT 1 AS ok WHERE EXISTS (SELECT 1 FROM app_users WHERE tg_user_id = ?1) OR EXISTS (SELECT 1 FROM user_settings WHERE tg_user_id = ?1) OR EXISTS (SELECT 1 FROM orders WHERE tg_user_id = ?1) OR EXISTS (SELECT 1 FROM referrals WHERE invitee_id = ?1)"
      ).bind(inviteeId).first(),
      env.DB.prepare("SELECT 1 AS ok WHERE EXISTS (SELECT 1 FROM app_users WHERE tg_user_id = ?1) OR EXISTS (SELECT 1 FROM user_settings WHERE tg_user_id = ?1)").bind(inviterId).first(),
      env.DB.prepare("SELECT COUNT(*) AS total FROM referrals WHERE inviter_id = ? AND created_at > ?").bind(inviterId, now - DAY).first(),
    ]);
    // Приглашённым считается только новый пользователь, которого мы ещё не знали.
    if (known || !inviter || Number(recent?.total || 0) >= REFERRALS_PER_INVITER_PER_DAY) return false;
    const result = await env.DB.prepare("INSERT OR IGNORE INTO referrals (invitee_id, inviter_id, created_at) VALUES (?, ?, ?)")
      .bind(inviteeId, inviterId, now).run();
    return Number(result?.meta?.changes || 0) === 1;
  }

  async function qualifyReferral(env, inviteeId) {
    const result = await env.DB.prepare("UPDATE referrals SET qualified_at = ? WHERE invitee_id = ? AND qualified_at IS NULL")
      .bind(nowSec(), inviteeId).run();
    if (Number(result?.meta?.changes || 0) !== 1) return;
    const row = await env.DB.prepare("SELECT inviter_id FROM referrals WHERE invitee_id = ?").bind(inviteeId).first();
    if (!row) return;
    const lang = await getUserLang(env, row.inviter_id);
    await telegramApi(env, "sendMessage", { chat_id: Number(row.inviter_id), text: tr(lang, "ref.joined") }).catch(() => {});
  }

  // Вызывается после реальной покупки Premium приглашённым. chargeId делает награду единственной на покупку.
  async function rewardInviter(env, buyerId, chargeId, amount = Infinity) {
    try {
      // Дешёвые акционные покупки не дают награду (защита от накрутки).
      if (Number(amount) < intEnv(env.REFERRAL_MIN_STARS, 89)) return false;
      const row = await env.DB.prepare("SELECT inviter_id FROM referrals WHERE invitee_id = ? AND qualified_at IS NOT NULL").bind(buyerId).first();
      if (!row) return false;
      const granted = await grantPremiumDays(env, row.inviter_id, REFERRAL_DAYS, "referral", chargeId);
      if (!granted) return false;
      const until = await bonusUntil(env, row.inviter_id);
      const lang = await getUserLang(env, row.inviter_id);
      await telegramApi(env, "sendMessage", {
        chat_id: Number(row.inviter_id),
        text: tr(lang, "ref.reward", { days: REFERRAL_DAYS, date: formatDate(lang, until || nowSec()) }),
      }).catch(() => {});
      return true;
    } catch (error) {
      console.error("Referral reward failed", error?.message || "unknown");
      return false;
    }
  }

  async function referralInfo(env, userId) {
    const [counts, days] = await Promise.all([
      env.DB.prepare("SELECT COUNT(*) AS total, COUNT(qualified_at) AS qualified FROM referrals WHERE inviter_id = ?").bind(userId).first(),
      env.DB.prepare("SELECT COALESCE(SUM(days), 0) AS total FROM premium_grants WHERE tg_user_id = ? AND source = 'referral'").bind(userId).first(),
    ]);
    return {
      invited: Number(counts?.qualified || 0),
      pending: Number(counts?.total || 0) - Number(counts?.qualified || 0),
      rewardedDays: Number(days?.total || 0),
      rewardDays: REFERRAL_DAYS,
      bonusUntil: await bonusUntil(env, userId),
    };
  }

  // ---------- прослушивания и статистика ----------
  async function recordListenStart(env, userId, trackId) {
    await env.DB.prepare("INSERT INTO listen_events (tg_user_id, track_id, played_at, seconds) VALUES (?, ?, ?, 0)")
      .bind(userId, trackId, nowSec()).run();
    await qualifyReferral(env, userId).catch(error => console.error("qualifyReferral", error?.message));
  }

  async function addListenSeconds(env, userId, body) {
    const trackId = Number(body.trackId);
    const seconds = Math.max(0, Math.min(MAX_LISTEN_SECONDS_PER_CALL, Math.floor(Number(body.seconds) || 0)));
    if (!Number.isInteger(trackId) || trackId <= 0 || !seconds) return { ok: true };
    await env.DB.prepare(
      "UPDATE listen_events SET seconds = seconds + ? WHERE id = (SELECT id FROM listen_events WHERE tg_user_id = ? AND track_id = ? ORDER BY id DESC LIMIT 1)"
    ).bind(seconds, userId, trackId).run();
    return { ok: true };
  }

  function pickTopArtist(rows, clean) {
    const merged = new Map();
    for (const row of rows) {
      const name = clean ? clean(row.name) : String(row.name || "");
      if (name) merged.set(name, (merged.get(name) || 0) + Number(row.n));
    }
    const best = [...merged].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
    return best ? { name: best[0], plays: best[1] } : null;
  }

  async function userStats(env, origin, userId) {
    const [total, topTrack, topArtist] = await Promise.all([
      env.DB.prepare("SELECT COUNT(*) AS plays, COALESCE(SUM(seconds), 0) AS seconds FROM listen_events WHERE tg_user_id = ?").bind(userId).first(),
      env.DB.prepare(
        `SELECT ${TRACK_COLUMNS}, (SELECT COUNT(*) FROM listen_events e WHERE e.track_id = tracks.id AND e.tg_user_id = ?1) AS n FROM tracks WHERE id = (SELECT track_id FROM listen_events WHERE tg_user_id = ?1 GROUP BY track_id ORDER BY COUNT(*) DESC, MAX(id) DESC LIMIT 1)`
      ).bind(userId).first(),
      env.DB.prepare(
        "SELECT t.performer AS name, COUNT(*) AS n FROM listen_events e JOIN tracks t ON t.id = e.track_id WHERE e.tg_user_id = ? AND t.performer <> '' GROUP BY t.performer ORDER BY n DESC, t.performer LIMIT 40"
      ).bind(userId).all(),
    ]);
    const [track] = topTrack ? await publicTracks(env, origin, [topTrack]) : [];
    return {
      plays: Number(total?.plays || 0),
      seconds: Number(total?.seconds || 0),
      topTrack: track ? { ...track, plays: Number(topTrack.n) } : null,
      topArtist: pickTopArtist(topArtist.results || [], cleanTrackText),
    };
  }

  // ---------- реклама за вознаграждение ----------
  // Провайдер рекламы: CleanAds (если задан CLEANADS_PLACEMENT_ID) или Adsgram (если задан ADSGRAM_BLOCK_ID).
  const adsProvider = env => (env.CLEANADS_PLACEMENT_ID ? "cleanads" : env.ADSGRAM_BLOCK_ID ? "adsgram" : null);
  const adsEnabled = env => adsProvider(env) !== null;
  const adSecret = env => (adsProvider(env) === "cleanads" ? env.CLEANADS_CALLBACK_SECRET : env.ADS_REWARD_SECRET);
  const adMinSeconds = env => intEnv(env.ADS_MIN_SECONDS, adsProvider(env) === "cleanads" ? 12 : 5);
  const adCapDays = env => intEnv(env.ADS_CAP_DAYS, 30) || 30;

  async function adsStatus(env, userId) {
    const day = today();
    const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM ad_views WHERE tg_user_id = ? AND day = ? AND status = 'confirmed'").bind(userId, day).first();
    const rewarded = await env.DB.prepare("SELECT 1 AS ok FROM premium_grants WHERE source = 'ads' AND ref = ?").bind(`${userId}:${day}`).first();
    return {
      enabled: adsEnabled(env),
      provider: adsProvider(env),
      blockId: adsProvider(env) === "adsgram" ? String(env.ADSGRAM_BLOCK_ID) : null,
      placementId: adsProvider(env) === "cleanads" ? String(env.CLEANADS_PLACEMENT_ID) : null,
      test: adsProvider(env) === "cleanads" && ["1", "true"].includes(String(env.CLEANADS_TEST || "").toLowerCase()),
      goal: AD_GOAL,
      done: Math.min(AD_GOAL, Number(row?.n || 0)),
      rewardDays: AD_REWARD_DAYS,
      rewardedToday: Boolean(rewarded),
      verified: Boolean(adSecret(env)),
      bonusUntil: await bonusUntil(env, userId),
    };
  }

  async function adsStart(env, userId, lang) {
    if (!adsEnabled(env)) throw new UserError(tr(lang, "api.ads_off"), 409, "ads_off");
    await settleLateViews(env, userId);
    const day = today();
    const stats = await adsStatus(env, userId);
    if (stats.rewardedToday || stats.done >= AD_GOAL) throw new UserError(tr(lang, "api.ads_limit"), 429, "ads_limit");
    const started = await env.DB.prepare("SELECT COUNT(*) AS n FROM ad_views WHERE tg_user_id = ? AND day = ?").bind(userId, day).first();
    if (Number(started?.n || 0) >= MAX_AD_STARTS_PER_DAY) throw new UserError(tr(lang, "api.ads_limit"), 429, "ads_limit");
    // Старые незавершённые попытки не накапливаются.
    await env.DB.prepare("DELETE FROM ad_views WHERE tg_user_id = ? AND status = 'started' AND started_at < ?").bind(userId, nowSec() - 3600).run();
    const result = await env.DB.prepare("INSERT INTO ad_views (tg_user_id, day, started_at) VALUES (?, ?, ?)").bind(userId, day, nowSec()).run();
    return { viewId: Number(result.meta.last_row_id), ...stats };
  }

  async function adsComplete(env, userId, viewIdRaw, lang) {
    if (!adsEnabled(env)) throw new UserError(tr(lang, "api.ads_off"), 409, "ads_off");
    const viewId = Number(viewIdRaw);
    const view = Number.isInteger(viewId)
      ? await env.DB.prepare("SELECT id, day, started_at, callback_at, status FROM ad_views WHERE id = ? AND tg_user_id = ?").bind(viewId, userId).first()
      : null;
    if (!view) throw new UserError(tr(lang, "api.ads_wait"), 400, "ads_bad_view");
    if (view.status === "confirmed") return { ...(await adsStatus(env, userId)), counted: false };
    if (nowSec() - Number(view.started_at) < adMinSeconds(env)) throw new UserError(tr(lang, "api.ads_wait"), 400, "ads_too_fast");
    // Если настроен секрет, засчитываем только после серверного уведомления от провайдера рекламы.
    if (adSecret(env) && !view.callback_at) return { ...(await adsStatus(env, userId)), counted: false, pending: true };
    const counted = await confirmView(env, userId, view);
    return { ...(await adsStatus(env, userId)), counted };
  }

  async function confirmView(env, userId, view) {
    const claim = await env.DB.prepare("UPDATE ad_views SET status = 'confirmed', confirmed_at = ? WHERE id = ? AND status = 'started'").bind(nowSec(), view.id).run();
    if (Number(claim?.meta?.changes || 0) !== 1) return false;
    const status = await adsStatus(env, userId);
    if (status.done >= AD_GOAL && Number(view.day) === today()) {
      await grantPremiumDays(env, userId, AD_REWARD_DAYS, "ads", `${userId}:${view.day}`, { capDays: adCapDays(env) });
    }
    return true;
  }

  // Уведомление от провайдера могло прийти позже, чем приложение перестало ждать: засчитываем такие просмотры при следующем обращении.
  async function settleLateViews(env, userId) {
    if (!adsEnabled(env)) return;
    const late = (await env.DB.prepare(
      "SELECT id, day, started_at FROM ad_views WHERE tg_user_id = ? AND status = 'started' AND callback_at IS NOT NULL AND started_at > ? ORDER BY id"
    ).bind(userId, nowSec() - 3600).all()).results || [];
    for (const view of late) {
      if (nowSec() - Number(view.started_at) < adMinSeconds(env)) continue;
      await confirmView(env, userId, view);
    }
  }

  const markCallback = async (env, userId, impId) => {
    const now = nowSec();
    // Одно уведомление (imp_id) засчитывается только один раз; привязываем к последнему ожидающему просмотру.
    try {
      const result = await env.DB.prepare(
        "UPDATE ad_views SET callback_at = ?, imp_id = ? WHERE id = (SELECT id FROM ad_views WHERE tg_user_id = ? AND status = 'started' AND callback_at IS NULL AND started_at > ? ORDER BY id DESC LIMIT 1)"
      ).bind(now, impId, userId, now - 900).run();
      return Number(result?.meta?.changes || 0) === 1;
    } catch {
      return false; // повтор imp_id нарушает UNIQUE
    }
  };

  // Adsgram: GET /api/ads/reward?userid=...&secret=...
  async function adsProviderCallback(env, url) {
    const secret = env.ADS_REWARD_SECRET;
    if (adsProvider(env) !== "adsgram" || !secret || !safeEqual(url.searchParams.get("secret") || "", secret)) return false;
    const userId = cleanId(url.searchParams.get("userid"));
    if (!userId) return false;
    return markCallback(env, userId, null);
  }

  // CleanAds: GET /api/ads/cleanads?imp_id=..&placement_id=..&user_id=..&ts=..&sig=..
  // sig = hex(HMAC_SHA256(callback_secret, "imp_id:user_id:ts"))
  async function cleanAdsCallback(env, url) {
    const secret = env.CLEANADS_CALLBACK_SECRET;
    if (adsProvider(env) !== "cleanads" || !secret) return false;
    const q = name => url.searchParams.get(name) || "";
    const impId = q("imp_id");
    const userId = cleanId(q("user_id"));
    const ts = Number(q("ts"));
    if (!impId || impId.length > 128 || !userId || !Number.isInteger(ts) || Math.abs(nowSec() - ts) > 600) return false;
    if (q("placement_id") && q("placement_id") !== String(env.CLEANADS_PLACEMENT_ID)) return false;
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${impId}:${userId}:${ts}`));
    const expected = Array.from(new Uint8Array(mac), b => b.toString(16).padStart(2, "0")).join("");
    if (!safeEqual(q("sig").toLowerCase(), expected)) return false;
    return markCallback(env, userId, impId);
  }

  // ---------- собственная реклама (баннеры / видео) ----------
  async function adsFeed(env) {
    const rows = await env.DB.prepare("SELECT id, kind, title, media_url, link_url FROM ads WHERE active = 1 ORDER BY RANDOM() LIMIT 1").all();
    const ad = rows.results?.[0];
    if (!ad) return { ad: null };
    await env.DB.prepare("UPDATE ads SET impressions = impressions + 1 WHERE id = ?").bind(ad.id).run();
    return { ad: { id: Number(ad.id), kind: ad.kind, title: ad.title, mediaUrl: ad.media_url, linkUrl: ad.link_url } };
  }

  async function adsEvent(env, body) {
    const id = Number(body.id);
    if (!Number.isInteger(id) || body.type !== "click") return { ok: true };
    await env.DB.prepare("UPDATE ads SET clicks = clicks + 1 WHERE id = ?").bind(id).run();
    return { ok: true };
  }

  // ---------- админ-панель ----------
  function requireAdmin(env, userId, lang) {
    if (!isAdmin(env, userId)) throw new UserError(tr(lang, "api.admin_only"), 403, "admin_only");
  }

  async function count(env, sql, ...binds) {
    const row = await env.DB.prepare(sql).bind(...binds).first();
    return Number(Object.values(row || { n: 0 })[0] || 0);
  }

  async function adminStats(env) {
    const now = nowSec();
    const day = today();
    const [users, newUsers, activeToday, paidPremium, paidPro, bonusUsers, tracks, plays, plays7, rev, rev30, packRev, packRev30, pending, refTotal, refQualified, adsToday, adsTotal, inhouse] = await Promise.all([
      count(env, "SELECT COUNT(*) FROM app_users"),
      count(env, "SELECT COUNT(*) FROM app_users WHERE first_seen > ?", now - 7 * DAY),
      count(env, "SELECT COUNT(*) FROM app_users WHERE last_seen > ?", now - DAY),
      count(env, "SELECT COUNT(*) FROM subscriptions WHERE status = 'active' AND expires_at > ? AND plan = 'premium'", now),
      count(env, "SELECT COUNT(*) FROM subscriptions WHERE status = 'active' AND expires_at > ? AND plan = 'pro'", now),
      count(env, "SELECT COUNT(*) FROM bonus_premium WHERE expires_at > ?", now),
      count(env, "SELECT COUNT(*) FROM tracks"),
      count(env, "SELECT COUNT(*) FROM listen_events"),
      count(env, "SELECT COUNT(*) FROM listen_events WHERE played_at > ?", now - 7 * DAY),
      count(env, "SELECT COALESCE(SUM(amount), 0) FROM payments"),
      count(env, "SELECT COALESCE(SUM(amount), 0) FROM payments WHERE paid_at > ?", now - 30 * DAY),
      count(env, "SELECT COALESCE(SUM(amount), 0) FROM pack_payments"),
      count(env, "SELECT COALESCE(SUM(amount), 0) FROM pack_payments WHERE paid_at > ?", now - 30 * DAY),
      count(env, "SELECT COUNT(*) FROM audio_submissions WHERE status = 'pending'"),
      count(env, "SELECT COUNT(*) FROM referrals"),
      count(env, "SELECT COUNT(*) FROM referrals WHERE qualified_at IS NOT NULL"),
      count(env, "SELECT COUNT(*) FROM ad_views WHERE status = 'confirmed' AND day = ?", day),
      count(env, "SELECT COUNT(*) FROM ad_views WHERE status = 'confirmed'"),
      env.DB.prepare("SELECT COALESCE(SUM(impressions), 0) AS views, COALESCE(SUM(clicks), 0) AS clicks, COUNT(*) AS total, COALESCE(SUM(active), 0) AS active FROM ads").first(),
    ]);
    return {
      users: { total: users, new7d: newUsers, activeToday },
      premium: { paidPremium, paidPro, bonus: bonusUsers },
      content: { tracks, plays, plays7d: plays7, pendingSubmissions: pending },
      revenue: { stars: rev + packRev, stars30d: rev30 + packRev30, subscriptions: rev, packs: packRev },
      referrals: { total: refTotal, qualified: refQualified },
      rewardedAds: { today: adsToday, total: adsTotal },
      inhouseAds: { total: Number(inhouse?.total || 0), active: Number(inhouse?.active || 0), impressions: Number(inhouse?.views || 0), clicks: Number(inhouse?.clicks || 0) },
    };
  }

  async function adminPremiumList(env) {
    const now = nowSec();
    const rows = await env.DB.prepare(
      `SELECT u.tg_user_id AS id, COALESCE(a.first_name, '') AS name, COALESCE(a.username, '') AS username, s.plan AS plan, s.expires_at AS paid_until, b.expires_at AS bonus_until
       FROM (SELECT tg_user_id FROM subscriptions WHERE status = 'active' AND expires_at > ?1 UNION SELECT tg_user_id FROM bonus_premium WHERE expires_at > ?1) u
       LEFT JOIN app_users a ON a.tg_user_id = u.tg_user_id
       LEFT JOIN subscriptions s ON s.tg_user_id = u.tg_user_id AND s.status = 'active' AND s.expires_at > ?1
       LEFT JOIN bonus_premium b ON b.tg_user_id = u.tg_user_id AND b.expires_at > ?1
       ORDER BY COALESCE(s.expires_at, b.expires_at) DESC LIMIT 100`
    ).bind(now).all();
    return {
      users: (rows.results || []).map(r => ({
        id: r.id, name: r.name, username: r.username, plan: r.plan || null,
        paidUntil: r.paid_until ? Number(r.paid_until) : null, bonusUntil: r.bonus_until ? Number(r.bonus_until) : null,
      })),
    };
  }

  const publicAd = r => ({ id: Number(r.id), kind: r.kind, title: r.title, mediaUrl: r.media_url, linkUrl: r.link_url, active: Boolean(r.active), impressions: Number(r.impressions), clicks: Number(r.clicks) });

  async function adminAds(env, body, lang) {
    const action = String(body.action || "list");
    if (action === "create") {
      const kind = body.kind === "video" ? "video" : body.kind === "image" ? "image" : null;
      const title = String(body.title || "").trim().slice(0, 80);
      const mediaUrl = String(body.mediaUrl || "").trim();
      const linkUrl = String(body.linkUrl || "").trim();
      if (!kind || !isHttps(mediaUrl) || (linkUrl && !isHttps(linkUrl)) || mediaUrl.length > 500 || linkUrl.length > 500) {
        throw new UserError(tr(lang, "api.bad_ad"), 400, "bad_ad");
      }
      await env.DB.prepare("INSERT INTO ads (kind, title, media_url, link_url, active, created_at) VALUES (?, ?, ?, ?, 1, ?)")
        .bind(kind, title, mediaUrl, linkUrl, nowSec()).run();
    } else if (action === "toggle" || action === "delete") {
      const id = Number(body.id);
      if (!Number.isInteger(id)) throw new UserError(tr(lang, "api.bad_ad"), 400, "bad_ad");
      if (action === "toggle") await env.DB.prepare("UPDATE ads SET active = CASE active WHEN 1 THEN 0 ELSE 1 END WHERE id = ?").bind(id).run();
      else await env.DB.prepare("DELETE FROM ads WHERE id = ?").bind(id).run();
    }
    const rows = await env.DB.prepare("SELECT * FROM ads ORDER BY id DESC LIMIT 100").all();
    return { ads: (rows.results || []).map(publicAd) };
  }

  // ---------- пакеты Premium на 7 и 90 дней ----------
  // Первая в жизни покупка Premium (пакет 7 дней) — по акционной цене. Только один раз на пользователя.
  async function firstPurchaseOffer(env, userId) {
    const stars = intEnv(env.FIRST_PACK7_STARS, 15) || 15;
    const row = await env.DB.prepare(
      "SELECT (SELECT COUNT(*) FROM payments WHERE tg_user_id = ?1) + (SELECT COUNT(*) FROM pack_payments WHERE tg_user_id = ?1) AS n"
    ).bind(userId).first();
    return Number(row?.n || 0) === 0 ? { 7: stars } : null;
  }

  async function createPackInvoice(env, userId, daysRaw, lang) {
    const days = Number(daysRaw);
    let stars = packPrices(env)[days];
    if (!stars) throw new UserError(tr(lang, "invoice.unknown"), 409, "invoice");
    const offer = days === 7 ? await firstPurchaseOffer(env, userId) : null;
    if (offer) stars = offer[7];
    const now = nowSec();
    const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM pack_orders WHERE tg_user_id = ? AND created_at > ?").bind(userId, now - 600).first();
    if (Number(recent?.n || 0) >= 5) throw new UserError(tr(lang, "invoice.toomany"), 409, "invoice");
    const prev = await env.DB.prepare(
      "SELECT order_id, invoice_url FROM pack_orders WHERE tg_user_id = ? AND days = ? AND amount = ? AND status = 'pending' AND created_at > ? ORDER BY created_at DESC LIMIT 1"
    ).bind(userId, days, stars, now - 600).first();
    if (prev?.invoice_url) return { invoiceUrl: prev.invoice_url, orderId: prev.order_id, days, stars };
    const orderId = crypto.randomUUID().replaceAll("-", "");
    await env.DB.prepare("INSERT INTO pack_orders (order_id, tg_user_id, days, amount, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'pending', ?, ?)")
      .bind(orderId, userId, days, stars, now, now).run();
    try {
      const invoiceUrl = await telegramApi(env, "createInvoiceLink", {
        title: tr(lang, "pack.title"),
        description: tr(lang, "pack.desc", { days }),
        payload: `pk_${orderId}`,
        provider_token: "",
        currency: "XTR",
        prices: [{ label: tr(lang, "pack.label", { days }), amount: stars }],
      });
      await env.DB.prepare("UPDATE pack_orders SET invoice_url = ?, updated_at = ? WHERE order_id = ?").bind(invoiceUrl, now, orderId).run();
      return { invoiceUrl, orderId, days, stars };
    } catch (error) {
      await env.DB.prepare("UPDATE pack_orders SET status = 'failed', updated_at = ? WHERE order_id = ?").bind(nowSec(), orderId).run();
      throw error;
    }
  }

  const isPackPayload = payload => String(payload || "").startsWith("pk_");

  async function answerPackPreCheckout(env, query) {
    const order = await env.DB.prepare("SELECT tg_user_id, amount, status FROM pack_orders WHERE order_id = ?")
      .bind(String(query.invoice_payload).slice(3)).first();
    const valid = order && order.tg_user_id === String(query.from?.id) && query.currency === "XTR"
      && Number(query.total_amount) === Number(order.amount) && order.status === "pending";
    if (valid) return telegramApi(env, "answerPreCheckoutQuery", { pre_checkout_query_id: query.id, ok: true });
    const lang = await getUserLang(env, query.from?.id, query.from?.language_code);
    return telegramApi(env, "answerPreCheckoutQuery", { pre_checkout_query_id: query.id, ok: false, error_message: tr(lang, "invoice.invalid") });
  }

  async function recordPackPayment(env, message, updateId) {
    const payment = message.successful_payment;
    const userId = String(message.from?.id || "");
    const orderId = String(payment.invoice_payload || "").slice(3);
    const chargeId = String(payment.telegram_payment_charge_id || "");
    const order = await env.DB.prepare("SELECT order_id, tg_user_id, days, amount FROM pack_orders WHERE order_id = ?").bind(orderId).first();
    const lang = await getUserLang(env, userId, message.from?.language_code);
    if (!order || !chargeId || order.tg_user_id !== userId || payment.currency !== "XTR" || Number(payment.total_amount) !== Number(order.amount)) {
      console.error("Unmatched pack payment", updateId, orderId, userId);
      await telegramApi(env, "sendMessage", { chat_id: message.chat.id, text: tr(lang, "pay.unmatched", { support: tr(lang, "support") }) }).catch(() => {});
      return;
    }
    const now = nowSec();
    const writes = await env.DB.batch([
      env.DB.prepare("INSERT OR IGNORE INTO pack_payments (charge_id, order_id, tg_user_id, days, amount, paid_at, update_id) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(chargeId, orderId, userId, Number(order.days), Number(payment.total_amount), now, updateId),
      env.DB.prepare("UPDATE pack_orders SET status = 'paid', updated_at = ? WHERE order_id = ? AND changes() = 1").bind(now, orderId),
    ]);
    if (!Number(writes?.[0]?.meta?.changes || 0)) return;
    await grantPremiumDays(env, userId, Number(order.days), "pack", chargeId);
    const until = await bonusUntil(env, userId);
    await telegramApi(env, "sendMessage", {
      chat_id: message.chat.id,
      text: tr(lang, "pack.ok", { days: order.days, date: formatDate(lang, until || now) }),
    }).catch(error => console.error("Could not send pack receipt", error.message));
    await rewardInviter(env, userId, chargeId, Number(payment.total_amount));
  }

  return {
    touchUser, bonusUntil, grantPremiumDays, attachReferral, qualifyReferral, rewardInviter, referralInfo,
    recordListenStart, addListenSeconds, userStats,
    adsStatus, settleLateViews, adsStart, adsComplete, adsProviderCallback, cleanAdsCallback, firstPurchaseOffer, adsFeed, adsEvent,
    requireAdmin, adminStats, adminPremiumList, adminAds,
    createPackInvoice, isPackPayload, answerPackPreCheckout, recordPackPayment,
  };
}
