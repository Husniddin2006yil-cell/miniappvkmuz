// YouTube Data API v3: только поиск и метаданные (название, канал, обложка, длительность).
// Аудио НЕ извлекается: воспроизведение идёт только через официальный встроенный плеер YouTube (видимый).
// Ключ YOUTUBE_API_KEY хранится как секрет Cloudflare и никогда не попадает на клиент.

const API = "https://www.googleapis.com/youtube/v3";
const TIMEOUT_MS = 6000;
const MAX_RESULTS = 15;
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

export class YouTubeError extends Error {
  constructor(code, status = 502) { super(code); this.code = code; this.status = status; }
}

export function cleanYtQuery(raw) {
  const text = String(raw || "").normalize("NFKC").replace(/[^\p{L}\p{N}\s'&.-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 100);
  return text.length >= 2 ? text : "";
}

// ISO 8601 (PT1H2M3S) -> секунды
export function parseIsoDuration(value) {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(String(value || ""));
  if (!m) return 0;
  return (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0);
}

function decodeEntities(text) {
  return String(text || "").replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">");
}

// Версии-«двойники» (каверы, ремиксы, караоке и т.п.) скрываем, если пользователь сам их не искал.
const VARIANT_WORDS = ["cover", "covered", "remix", "karaoke", "instrumental", "slowed", "sped up", "speed up", "nightcore", "reverb", "mashup", "8d", "bass boosted", "reaction", "tutorial", "кавер", "ремикс", "караоке", "минус", "kover", "remiks"];
const NOISE = /\b(official|video|audio|clip|music video|lyrics?|lyric video|hd|4k|mv|klip|rasmiy|клип|официальный)\b/gi;

export function titleCore(title) {
  return String(title || "").normalize("NFKC").toLowerCase()
    .replace(/[(\[{][^)\]}]*[)\]}]/g, " ").replace(NOISE, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function hasWord(text, word) {
  return new RegExp(`(^|[^\\p{L}\\p{N}])${word.replace(/ /g, "\\s+")}([^\\p{L}\\p{N}]|$)`, "iu").test(text);
}

export function isVariant(title, query) {
  const text = String(title || "").normalize("NFKC").toLowerCase();
  const asked = String(query || "").normalize("NFKC").toLowerCase();
  return VARIANT_WORDS.some(word => hasWord(text, word) && !hasWord(asked, word));
}

async function call(fetchImpl, path, params, key) {
  const url = new URL(`${API}/${path}`);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  url.searchParams.set("key", key);
  let response;
  try {
    response = await fetchImpl(url.toString(), { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { Accept: "application/json" } });
  } catch {
    throw new YouTubeError("yt_unavailable");
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    const reason = body?.error?.errors?.[0]?.reason || "";
    if (response.status === 403 && /quota|rateLimit|dailyLimit/i.test(reason)) throw new YouTubeError("yt_quota", 429);
    throw new YouTubeError("yt_unavailable");
  }
  return response.json();
}

export async function searchYouTube(rawQuery, key, fetchImpl = fetch, { exclude = "" } = {}) {
  if (!key) throw new YouTubeError("yt_disabled", 503);
  const query = cleanYtQuery(rawQuery);
  if (!query) return { query: "", tracks: [] };
  const found = await call(fetchImpl, "search", {
    part: "snippet", type: "video", videoCategoryId: "10", videoEmbeddable: "true",
    safeSearch: "moderate", maxResults: String(MAX_RESULTS), q: query,
  }, key);
  const ids = [...new Set((found.items || []).map(item => item?.id?.videoId).filter(id => VIDEO_ID.test(id || "")))];
  if (!ids.length) return { query, tracks: [] };
  const details = await call(fetchImpl, "videos", { part: "contentDetails,snippet,status", id: ids.join(",") }, key);
  const byId = new Map((details.items || []).map(item => [item.id, item]));
  const tracks = [];
  const seen = new Set();
  const excludeCore = titleCore(String(exclude || "").slice(0, 200));
  for (const id of ids) {
    const item = byId.get(id);
    if (!item || item.status?.embeddable === false || item.status?.privacyStatus !== "public") continue;
    if (item.snippet?.liveBroadcastContent && item.snippet.liveBroadcastContent !== "none") continue;
    const duration = parseIsoDuration(item.contentDetails?.duration);
    if (duration < 30 || duration > 3600) continue; // не песня: отрывок или длинный микс/стрим
    const channel = decodeEntities(item.snippet?.channelTitle).replace(/\s*-\s*Topic$/i, "");
    const title = decodeEntities(item.snippet?.title).slice(0, 200);
    if (isVariant(title, query)) continue;
    const core = titleCore(title);
    if (core && excludeCore && (core === excludeCore || core.includes(excludeCore) || excludeCore.includes(core))) continue;
    if (core && seen.has(core)) continue;
    if (core) seen.add(core);
    tracks.push({
      videoId: id,
      title,
      performer: channel.slice(0, 120),
      duration,
      thumbnail: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
      pageUrl: `https://www.youtube.com/watch?v=${id}`,
    });
  }
  return { query, tracks: tracks.slice(0, 10) };
}
