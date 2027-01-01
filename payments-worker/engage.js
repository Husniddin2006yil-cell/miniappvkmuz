// Вовлечение: вкусы (онбординг), согласие на уведомления, уведомления бота (напоминание о конце Premium, итоги недели).
// Уведомления по умолчанию ВЫКЛЮЧЕНЫ: включаются только переменной NOTIFY_ENABLED=1.
import { TAGS } from "./discover.js";

const DAY = 86_400;
const nowSec = () => Math.floor(Date.now() / 1000);
export const MAX_TASTES = 6;

export function cleanTasteTags(value) {
  const list = Array.isArray(value) ? value : String(value || "").split(",");
  return [...new Set(list.map(x => String(x).trim()).filter(x => TAGS.includes(x)))].slice(0, MAX_TASTES);
}

export function createEngage({ telegramApi, getUserLang, botText, publicTrackTitle = null }) {
  async function getPrefs(env, userId) {
    const row = await env.DB.prepare("SELECT tags, onboarded, notify FROM user_prefs WHERE tg_user_id = ?").bind(String(userId)).first();
    return { tags: cleanTasteTags(row?.tags), onboarded: Number(row?.onboarded) === 1, notify: row ? Number(row.notify) === 1 : true };
  }

  async function setPrefs(env, userId, body) {
    const id = String(userId);
    const prev = await getPrefs(env, id);
    const tags = body.tags === undefined ? prev.tags : cleanTasteTags(body.tags);
    const onboarded = body.onboarded === undefined ? prev.onboarded : Boolean(body.onboarded);
    const notify = body.notify === undefined ? prev.notify : Boolean(body.notify);
    await env.DB.prepare(
      "INSERT INTO user_prefs (tg_user_id, tags, onboarded, notify, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(tg_user_id) DO UPDATE SET tags = excluded.tags, onboarded = excluded.onboarded, notify = excluded.notify, updated_at = excluded.updated_at"
    ).bind(id, tags.join(","), onboarded ? 1 : 0, notify ? 1 : 0, nowSec()).run();
    return { tags, onboarded, notify };
  }

  async function setNotify(env, userId, on) {
    await setPrefs(env, userId, { notify: on });
  }

  // ---------- уведомления ----------
  const fmtDate = (sec, lang) => new Date(sec * 1000).toLocaleDateString(lang === "en" ? "en-GB" : lang === "uz" ? "uz-UZ" : "ru-RU", { day: "numeric", month: "long" });

  async function send(env, row, kind, ref, text) {
    const openApp = { text: botText(row.lang, "notify.open"), web_app: { url: env.MINI_APP_URL } };
    try {
      // Сначала журнал (защита от повторов при гонках), потом отправка.
      const logged = await env.DB.prepare("INSERT OR IGNORE INTO notify_log (tg_user_id, kind, ref, sent_at) VALUES (?, ?, ?, ?)").bind(row.id, kind, ref, nowSec()).run();
      if (!Number(logged?.meta?.changes)) return false;
      await telegramApi(env, "sendMessage", { chat_id: row.id, text, reply_markup: { inline_keyboard: [[openApp]] } });
      return true;
    } catch (error) {
      const message = String(error?.message || "");
      // Пользователь заблокировал бота или удалил чат — больше не пишем.
      if (/blocked|deactivated|chat not found|user is deactivated/i.test(message)) await setNotify(env, row.id, false).catch(() => {});
      else console.error("Notify failed", message.slice(0, 120));
      return false;
    }
  }

  async function langFor(env, id) {
    return getUserLang(env, id, null);
  }

  async function sendExpiry(env, limit, now) {
    const rows = (await env.DB.prepare(
      `SELECT b.tg_user_id AS id, b.expires_at AS until FROM bonus_premium b
       LEFT JOIN user_prefs p ON p.tg_user_id = b.tg_user_id
       WHERE b.expires_at > ?1 AND b.expires_at < ?1 + ?2
         AND COALESCE(p.notify, 1) = 1
         AND EXISTS (SELECT 1 FROM pack_payments pp WHERE pp.tg_user_id = b.tg_user_id)
         AND NOT EXISTS (SELECT 1 FROM notify_log n WHERE n.tg_user_id = b.tg_user_id AND n.kind = 'expiry' AND n.sent_at > ?1 - 7 * ?3)
       ORDER BY b.expires_at LIMIT ?4`
    ).bind(now, 2 * DAY, DAY, limit).all()).results || [];
    let sent = 0;
    for (const r of rows) {
      const lang = await langFor(env, r.id);
      if (await send(env, { id: r.id, lang }, "expiry", String(r.until), botText(lang, "notify.expiry", { date: fmtDate(Number(r.until), lang) }))) sent++;
    }
    return sent;
  }

  async function sendWeekly(env, limit, now) {
    const week = Math.floor(now / DAY / 7);
    const since = now - 7 * DAY;
    const rows = (await env.DB.prepare(
      `SELECT u.tg_user_id AS id,
              SUM(e.seconds) AS secs,
              (SELECT t.title FROM listen_events e2 JOIN tracks t ON t.id = e2.track_id WHERE e2.tg_user_id = u.tg_user_id AND e2.played_at > ?1 GROUP BY e2.track_id ORDER BY COUNT(*) DESC, e2.track_id LIMIT 1) AS top_title
       FROM app_users u
       JOIN listen_events e ON e.tg_user_id = u.tg_user_id AND e.played_at > ?1
       LEFT JOIN user_prefs p ON p.tg_user_id = u.tg_user_id
       WHERE u.last_seen > ?2 AND COALESCE(p.notify, 1) = 1
         AND NOT EXISTS (SELECT 1 FROM notify_log n WHERE n.tg_user_id = u.tg_user_id AND n.kind = 'weekly' AND n.ref = ?3)
       GROUP BY u.tg_user_id
       HAVING SUM(e.seconds) >= 300
       ORDER BY u.tg_user_id LIMIT ?4`
    ).bind(since, now - 14 * DAY, String(week), limit).all()).results || [];
    if (!rows.length) return 0;
    const fresh = Number((await env.DB.prepare("SELECT COUNT(*) AS n FROM tracks WHERE added_at > ? AND hidden = 0").bind(since).first())?.n || 0);
    let sent = 0;
    for (const r of rows) {
      const lang = await langFor(env, r.id);
      const vars = { minutes: Math.max(1, Math.round(Number(r.secs) / 60)), track: String(r.top_title || "").slice(0, 80), fresh };
      const key = fresh > 0 ? "notify.weekly" : "notify.weekly_nofresh";
      if (await send(env, { id: r.id, lang }, "weekly", String(week), botText(lang, key, vars))) sent++;
    }
    return sent;
  }

  // Вызывается cron-триггером каждые 30 минут. За один запуск — не больше NOTIFY_BATCH сообщений (по умолчанию 20).
  async function runNotifications(env, at = new Date()) {
    if (String(env.NOTIFY_ENABLED) !== "1" || !env.BOT_TOKEN || !env.MINI_APP_URL) return { skipped: true };
    const now = Math.floor(at.getTime() / 1000);
    const batch = Math.min(200, Math.max(1, Number(env.NOTIFY_BATCH) || 20));
    let left = batch;
    const out = { expiry: 0, weekly: 0 };
    const hour = at.getUTCHours();
    // напоминания о конце Premium — днём (09:00–18:00 UTC), итоги недели — по воскресеньям 09:00–15:00 UTC
    if (hour >= 9 && hour < 18) { out.expiry = await sendExpiry(env, left, now); left -= out.expiry; }
    if (left > 0 && at.getUTCDay() === 0 && hour >= 9 && hour < 15) out.weekly = await sendWeekly(env, left, now);
    return out;
  }

  return { getPrefs, setPrefs, setNotify, runNotifications };
}
