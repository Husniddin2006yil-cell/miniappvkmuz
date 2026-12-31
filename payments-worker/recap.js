// «Мой год»: персональные итоги прослушивания + картинка для сторис.
const nowSec = () => Math.floor(Date.now() / 1000);
const MIN_PLAYS = 3;
const MAX_PNG_BYTES = 700_000;
const JPEG_MAGIC = [0xff, 0xd8, 0xff];
const CACHE_TTL = 6 * 3600;

// До конца января показываем итоги прошлого года.
export function recapYear(now = nowSec()) {
  const d = new Date(now * 1000);
  return d.getUTCMonth() === 0 ? d.getUTCFullYear() - 1 : d.getUTCFullYear();
}
export const yearRange = year => [Date.UTC(year, 0, 1) / 1000, Date.UTC(year + 1, 0, 1) / 1000];

// Исполнитель вида «t.me/канал» или «@канал» — это реклама канала, а не имя артиста: в итогах его не показываем.
export function mergeArtists(rows, clean, limit = 5) {
  const merged = new Map();
  for (const row of rows) {
    const name = clean(row.name);
    if (!name) continue;
    merged.set(name, (merged.get(name) || 0) + Number(row.n));
  }
  return [...merged].map(([name, n]) => ({ name, plays: n })).sort((a, b) => b.plays - a.plays || a.name.localeCompare(b.name)).slice(0, limit);
}

export function createRecap({ UserError, tr, publicTracks, TRACK_COLUMNS, cleanTrackText }) {
  // Пороги секунд для процентилей: считаем раз в несколько часов, чтобы не сканировать таблицу на каждый запрос.
  async function thresholds(env, from, to) {
    const key = `thr:${from}`;
    const cached = await env.DB.prepare("SELECT value, updated_at FROM recap_cache WHERE key = ?").bind(key).first();
    if (cached && nowSec() - Number(cached.updated_at) < CACHE_TTL) {
      try { return JSON.parse(cached.value); } catch { /* пересчитаем */ }
    }
    const rows = await env.DB.prepare(
      "SELECT SUM(seconds) AS s FROM listen_events WHERE played_at >= ? AND played_at < ? GROUP BY tg_user_id HAVING COUNT(*) >= ? ORDER BY s"
    ).bind(from, to, MIN_PLAYS).all();
    const values = (rows.results || []).map(r => Number(r.s || 0));
    const result = { n: values.length, q: [] };
    for (let p = 1; p <= 99; p++) result.q.push(values.length ? values[Math.min(values.length - 1, Math.floor((p / 100) * values.length))] : 0);
    await env.DB.prepare("INSERT INTO recap_cache (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
      .bind(key, JSON.stringify(result), nowSec()).run();
    return result;
  }

  async function build(env, origin, userId) {
    const year = recapYear();
    const [from, to] = yearRange(year);
    const total = await env.DB.prepare(
      "SELECT COUNT(*) AS plays, COALESCE(SUM(seconds), 0) AS seconds, COUNT(DISTINCT played_at / 86400) AS days, MIN(played_at) AS since FROM listen_events WHERE tg_user_id = ? AND played_at >= ? AND played_at < ?"
    ).bind(userId, from, to).first();
    const plays = Number(total?.plays || 0);
    if (plays < MIN_PLAYS) return { year, ready: false, plays };
    const seconds = Number(total.seconds || 0);
    const [tracks, artists, hours] = await Promise.all([
      env.DB.prepare(
        `SELECT ${TRACK_COLUMNS}, (SELECT COUNT(*) FROM listen_events e WHERE e.track_id = tracks.id AND e.tg_user_id = ?1 AND e.played_at >= ?2 AND e.played_at < ?3) AS n FROM tracks WHERE id IN (SELECT track_id FROM listen_events WHERE tg_user_id = ?1 AND played_at >= ?2 AND played_at < ?3 GROUP BY track_id ORDER BY COUNT(*) DESC, MAX(id) DESC LIMIT 5) ORDER BY n DESC, id DESC`
      ).bind(userId, from, to).all(),
      env.DB.prepare(
        "SELECT t.performer AS name, COUNT(*) AS n FROM listen_events e JOIN tracks t ON t.id = e.track_id WHERE e.tg_user_id = ? AND e.played_at >= ? AND e.played_at < ? AND t.performer <> '' GROUP BY t.performer ORDER BY n DESC, t.performer LIMIT 40"
      ).bind(userId, from, to).all(),
      env.DB.prepare(
        "SELECT (played_at % 86400) / 3600 AS h, COUNT(*) AS n FROM listen_events WHERE tg_user_id = ? AND played_at >= ? AND played_at < ? GROUP BY h"
      ).bind(userId, from, to).all(),
    ]);
    const counts = new Map((tracks.results || []).map(r => [Number(r.id), Number(r.n)]));
    const top = (await publicTracks(env, origin, tracks.results || [])).map(t => ({ ...t, plays: counts.get(t.id) || 0 }));
    const hist = Array(24).fill(0);
    for (const r of hours.results || []) hist[Number(r.h)] = Number(r.n);
    const thr = await thresholds(env, from, to);
    let topPercent = null;
    if (thr.n >= 20) {
      const below = thr.q.filter(v => v < seconds).length; // сколько процентилей мы превысили
      topPercent = Math.max(1, Math.min(99, 100 - below));
    }
    return {
      year, ready: true, plays, seconds, minutes: Math.round(seconds / 60), activeDays: Number(total.days || 0),
      since: Number(total.since || 0), topPercent,
      topTracks: top.map(t => ({ id: t.id, title: t.title, performer: t.performer, plays: t.plays })),
      topArtists: mergeArtists(artists.results || [], cleanTrackText),
      hoursUtc: hist,
    };
  }

  // Картинка итогов (JPEG из canvas клиента) — Telegram сторис принимает только https-ссылку.
  async function saveImage(env, origin, userId, body, lang) {
    const raw = String(body.png || "").replace(/^data:image\/jpeg;base64,/, "");
    if (!raw || raw.length > Math.ceil(MAX_PNG_BYTES * 4 / 3) + 8 || !/^[A-Za-z0-9+/=]+$/.test(raw)) throw new UserError(tr(lang, "recap.err.image"), 400, "recap");
    let head;
    try { head = atob(raw.slice(0, 16)); } catch { throw new UserError(tr(lang, "recap.err.image"), 400, "recap"); }
    if (!JPEG_MAGIC.every((b, i) => head.charCodeAt(i) === b)) throw new UserError(tr(lang, "recap.err.image"), 400, "recap");
    const prev = await env.DB.prepare("SELECT updated_at FROM recap_images WHERE tg_user_id = ?").bind(userId).first();
    if (prev && nowSec() - Number(prev.updated_at) < 5) throw new UserError(tr(lang, "invoice.toomany"), 429, "recap");
    const bytes = crypto.getRandomValues(new Uint8Array(12));
    const token = [...bytes].map(b => b.toString(16).padStart(2, "0")).join("");
    await env.DB.prepare(
      "INSERT INTO recap_images (tg_user_id, token, png_base64, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(tg_user_id) DO UPDATE SET token = excluded.token, png_base64 = excluded.png_base64, updated_at = excluded.updated_at"
    ).bind(userId, token, raw, nowSec()).run();
    return { url: `${origin}/year-card/${token}.jpg` };
  }

  async function serveImage(env, token) {
    if (!/^[0-9a-f]{24}$/.test(token)) return new Response("Not found", { status: 404 });
    const row = await env.DB.prepare("SELECT png_base64 FROM recap_images WHERE token = ?").bind(token).first();
    if (!row) return new Response("Not found", { status: 404 });
    const bin = atob(row.png_base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Response(bytes, { status: 200, headers: { "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=3600", "X-Content-Type-Options": "nosniff", "Access-Control-Allow-Origin": "*" } });
  }

  return { build, saveImage, serveImage };
}
