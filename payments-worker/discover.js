// Подборки: «Сделано для вас» (по истории прослушиваний), топ недели, новинки, жанры и настроения.
// Работает только внутри собственной библиотеки.

export const TAGS = ["pop", "rock", "hiphop", "electronic", "classical", "folk", "jazz", "rnb", "chill", "party", "sad", "love", "workout", "focus"];
const DAY = 86_400;
const LIMIT = 20;
const nowSec = () => Math.floor(Date.now() / 1000);

export function parseTags(text) {
  const found = new Set();
  for (const match of String(text || "").toLowerCase().matchAll(/#([a-z0-9_]{2,30})/g)) {
    const tag = match[1].replace(/^hip_?hop$|^rap$/, "hiphop").replace(/^r_?n_?b$/, "rnb");
    if (TAGS.includes(tag)) found.add(tag);
  }
  return [...found];
}

export function createDiscover({ publicTracks, TRACK_COLUMNS, getTasteTags = async () => [] }) {
  const marks = ids => ids.map(() => "?").join(",");

  async function hydrate(env, origin, ids, limit = LIMIT) {
    const unique = [...new Set(ids)].slice(0, limit);
    if (!unique.length) return [];
    const rows = (await env.DB.prepare(`SELECT ${TRACK_COLUMNS} FROM tracks WHERE id IN (${marks(unique)})`).bind(...unique).all()).results || [];
    const byId = new Map(rows.map(r => [Number(r.id), r]));
    return publicTracks(env, origin, unique.map(id => byId.get(id)).filter(Boolean));
  }

  async function newest(env) {
    const rows = await env.DB.prepare("SELECT id FROM tracks ORDER BY added_at DESC, id DESC LIMIT ?").bind(LIMIT).all();
    return (rows.results || []).map(r => Number(r.id));
  }

  async function weeklyTop(env) {
    const rows = await env.DB.prepare(
      "SELECT track_id AS id, COUNT(*) AS plays, COUNT(DISTINCT tg_user_id) AS listeners FROM listen_events WHERE played_at > ? AND track_id IN (SELECT id FROM tracks) GROUP BY track_id ORDER BY listeners DESC, plays DESC, track_id DESC LIMIT ?"
    ).bind(nowSec() - 7 * DAY, LIMIT).all();
    return (rows.results || []).map(r => Number(r.id));
  }

  async function forYouIds(env, userId) {
    const mine = (await env.DB.prepare(
      "SELECT track_id AS id, COUNT(*) AS n FROM listen_events WHERE tg_user_id = ? AND played_at > ? GROUP BY track_id ORDER BY n DESC, MAX(id) DESC LIMIT 60"
    ).bind(userId, nowSec() - 90 * DAY).all()).results || [];
    const taste = await getTasteTags(env, userId).catch(() => []);
    if (!mine.length) {
      if (!taste.length) return { ids: await weeklyTop(env), personal: false };
      // Новичок без истории: треки выбранных жанров, каждый день в другом порядке.
      const rows = (await env.DB.prepare(
        `SELECT DISTINCT track_id AS id FROM track_tags WHERE tag IN (${marks(taste)}) AND track_id IN (SELECT id FROM tracks WHERE hidden = 0) ORDER BY track_id DESC LIMIT 200`
      ).bind(...taste).all()).results || [];
      const day = Math.floor(nowSec() / DAY);
      const mixed = rows.map(r => Number(r.id)).sort((a, b) => ((a * 2654435761 + day * 40503) % 1009) - ((b * 2654435761 + day * 40503) % 1009));
      if (mixed.length) return { ids: mixed.slice(0, LIMIT), personal: true };
      return { ids: await weeklyTop(env), personal: false };
    }
    const played = new Map(mine.map(r => [Number(r.id), Number(r.n)]));
    const score = new Map();
    const add = (id, value) => score.set(id, (score.get(id) || 0) + value);

    // 1) любимые исполнители: их другие треки
    const performers = (await env.DB.prepare(
      "SELECT t.performer AS name, COUNT(*) AS n FROM listen_events e JOIN tracks t ON t.id = e.track_id WHERE e.tg_user_id = ? AND t.performer <> '' GROUP BY t.performer ORDER BY n DESC LIMIT 5"
    ).bind(userId).all()).results || [];
    const maxN = Math.max(1, ...performers.map(p => Number(p.n)));
    for (const p of performers) {
      const rows = (await env.DB.prepare("SELECT id FROM tracks WHERE performer = ? ORDER BY added_at DESC LIMIT 30").bind(p.name).all()).results || [];
      for (const r of rows) add(Number(r.id), 3 * (Number(p.n) / maxN));
    }

    // 2) «слушатели, как вы»: что слушают те, кто слушал ваши любимые треки
    const top = mine.slice(0, 20).map(r => Number(r.id));
    const others = (await env.DB.prepare(
      `SELECT DISTINCT tg_user_id AS u FROM listen_events WHERE track_id IN (${marks(top)}) AND tg_user_id <> ? LIMIT 200`
    ).bind(...top, userId).all()).results || [];
    if (others.length) {
      const users = others.map(r => r.u);
      const rows = (await env.DB.prepare(
        `SELECT track_id AS id, COUNT(DISTINCT tg_user_id) AS c FROM listen_events WHERE tg_user_id IN (${marks(users)}) AND track_id IN (SELECT id FROM tracks) GROUP BY track_id ORDER BY c DESC LIMIT 60`
      ).bind(...users).all()).results || [];
      const maxC = Math.max(1, ...rows.map(r => Number(r.c)));
      for (const r of rows) add(Number(r.id), 2 * (Number(r.c) / maxC));
    }

    // 3) такие же жанры и настроения, как у любимых треков
    const tags = (await env.DB.prepare(
      `SELECT tag, COUNT(*) AS n FROM track_tags WHERE track_id IN (${marks(top)}) GROUP BY tag ORDER BY n DESC LIMIT 3`
    ).bind(...top).all()).results || [];
    for (const tag of tags) {
      const rows = (await env.DB.prepare("SELECT track_id AS id FROM track_tags WHERE tag = ? ORDER BY track_id DESC LIMIT 30").bind(tag.tag).all()).results || [];
      for (const r of rows) add(Number(r.id), 1);
    }
    // выбранные при входе жанры тоже влияют на подборку
    for (const tag of taste) {
      const rows = (await env.DB.prepare("SELECT track_id AS id FROM track_tags WHERE tag = ? ORDER BY track_id DESC LIMIT 20").bind(tag).all()).results || [];
      for (const r of rows) add(Number(r.id), 0.8);
    }

    // уже заслушанное — ниже, новое — выше
    for (const [id, n] of played) if (score.has(id)) add(id, -Math.min(n, 4) * 1.5);
    const ranked = [...score.entries()].filter(([, s]) => s > 0).sort((a, b) => b[1] - a[1] || b[0] - a[0]).map(([id]) => id);
    const fresh = ranked.filter(id => !played.has(id));
    const ids = [...fresh, ...ranked.filter(id => played.has(id))].slice(0, LIMIT);
    return { ids: ids.length ? ids : await weeklyTop(env), personal: ids.length > 0 };
  }

  async function tagList(env) {
    const rows = (await env.DB.prepare("SELECT tag, COUNT(*) AS n FROM track_tags WHERE track_id IN (SELECT id FROM tracks) GROUP BY tag ORDER BY n DESC").all()).results || [];
    return rows.filter(r => TAGS.includes(r.tag)).map(r => ({ tag: r.tag, count: Number(r.n) }));
  }

  // «Похожие»: по тегам и исполнителям последних прослушанных треков (для «Волны»).
  async function similarIds(env, rawIds) {
    const seeds = [...new Set((Array.isArray(rawIds) ? rawIds : []).map(Number).filter(n => Number.isInteger(n) && n > 0))].slice(0, 5);
    if (!seeds.length) return [];
    const tags = ((await env.DB.prepare(`SELECT DISTINCT tag FROM track_tags WHERE track_id IN (${marks(seeds)})`).bind(...seeds).all()).results || []).map(r => r.tag);
    const performers = ((await env.DB.prepare(`SELECT DISTINCT performer FROM tracks WHERE id IN (${marks(seeds)}) AND performer <> ''`).bind(...seeds).all()).results || []).map(r => r.performer);
    const score = new Map();
    const add = (id, value) => score.set(id, (score.get(id) || 0) + value);
    if (tags.length) {
      const rows = (await env.DB.prepare(
        `SELECT track_id AS id, COUNT(*) AS n FROM track_tags WHERE tag IN (${marks(tags)}) AND track_id NOT IN (${marks(seeds)}) AND track_id IN (SELECT id FROM tracks WHERE hidden = 0) GROUP BY track_id ORDER BY n DESC, track_id DESC LIMIT 100`
      ).bind(...tags, ...seeds).all()).results || [];
      for (const r of rows) add(Number(r.id), Number(r.n));
    }
    if (performers.length) {
      const rows = (await env.DB.prepare(
        `SELECT id FROM tracks WHERE performer IN (${marks(performers)}) AND id NOT IN (${marks(seeds)}) AND hidden = 0 LIMIT 50`
      ).bind(...performers, ...seeds).all()).results || [];
      for (const r of rows) add(Number(r.id), 2);
    }
    return [...score.entries()].sort((a, b) => (b[1] - a[1]) + (Math.random() - 0.5)).slice(0, LIMIT).map(([id]) => id);
  }

  async function discover(env, origin, userId, body) {
    const section = String(body.section || "");
    if (section === "artist") {
      const name = String(body.name || "").trim().slice(0, 80);
      if (!name) return { tracks: [] };
      const rows = (await env.DB.prepare("SELECT id FROM tracks WHERE performer = ? COLLATE NOCASE AND hidden = 0 ORDER BY added_at DESC, id DESC LIMIT 60").bind(name).all()).results || [];
      return { name, tracks: await hydrate(env, origin, rows.map(r => Number(r.id)), 60) };
    }
    if (section === "similar") return { tracks: await hydrate(env, origin, await similarIds(env, body.trackIds)) };
    if (section === "genres") return { tags: await tagList(env) };
    if (section === "tag") {
      const tag = String(body.tag || "");
      if (!TAGS.includes(tag)) return { tracks: [] };
      const rows = (await env.DB.prepare("SELECT track_id AS id FROM track_tags WHERE tag = ? AND track_id IN (SELECT id FROM tracks) ORDER BY track_id DESC LIMIT ?").bind(tag, LIMIT).all()).results || [];
      return { tracks: await hydrate(env, origin, rows.map(r => Number(r.id))) };
    }
    if (section === "top") return { tracks: await hydrate(env, origin, await weeklyTop(env)) };
    if (section === "new") return { tracks: await hydrate(env, origin, await newest(env)) };
    if (section === "forYou") {
      const { ids, personal } = await forYouIds(env, userId);
      return { tracks: await hydrate(env, origin, ids), personal };
    }
    return { tracks: [] };
  }

  async function setTags(env, body) {
    const trackId = Number(body.trackId);
    const tags = [...new Set((Array.isArray(body.tags) ? body.tags : []).map(String).filter(t => TAGS.includes(t)))];
    if (!Number.isInteger(trackId) || trackId <= 0) return { ok: false };
    const exists = await env.DB.prepare("SELECT 1 AS ok FROM tracks WHERE id = ?").bind(trackId).first();
    if (!exists) return { ok: false };
    await env.DB.batch([
      env.DB.prepare("DELETE FROM track_tags WHERE track_id = ?").bind(trackId),
      ...tags.map(tag => env.DB.prepare("INSERT OR IGNORE INTO track_tags (track_id, tag) VALUES (?, ?)").bind(trackId, tag)),
    ]);
    return { ok: true, tags };
  }

  async function getTags(env, trackId) {
    const rows = (await env.DB.prepare("SELECT tag FROM track_tags WHERE track_id = ? ORDER BY tag").bind(trackId).all()).results || [];
    return rows.map(r => r.tag);
  }

  return { discover, setTags, getTags };
}
