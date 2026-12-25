import { licenseLabel } from "./archive.js";

const API_URL = "https://commons.wikimedia.org/w/api.php";
const MAX_RESULTS = 8;
const SEARCH_LIMIT = 20;
const MIN_SECONDS = 45;
const TIMEOUT_MS = 7000;
const AUDIO_EXTENSIONS = new Set(["mp3", "ogg", "oga", "opus", "wav", "flac"]);

function plainText(value) {
  return String(value || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);
}

function licenseInfo(metadata = {}) {
  const licenseUrl = plainText(metadata.LicenseUrl?.value);
  const shortName = plainText(metadata.LicenseShortName?.value);
  const label = licenseLabel(licenseUrl) || (/^public domain(?:\b|$)/i.test(shortName) ? "Public Domain" : null);
  if (!label || !["CC0", "Public Domain", "CC BY", "CC BY-SA"].includes(label)) return null;
  return { label, url: licenseUrl || null };
}

function cleanMediaUrl(value) {
  try {
    const url = new URL(value);
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch { return ""; }
}

export function isWikimediaAudioTarget(mediaUrl, pageUrl) {
  try {
    const media = new URL(mediaUrl);
    const page = new URL(pageUrl);
    const mediaPath = decodeURIComponent(media.pathname);
    const pagePath = decodeURIComponent(page.pathname);
    const extension = mediaPath.split("/").at(-1)?.split(".").at(-1)?.toLowerCase();
    return media.protocol === "https:" && media.hostname === "upload.wikimedia.org" &&
      !media.username && !media.password && !media.search && !media.hash &&
      /^\/wikipedia\/commons\/[a-f0-9]\/[a-f0-9]{2}\/[^/]+$/i.test(mediaPath) &&
      AUDIO_EXTENSIONS.has(extension) &&
      page.protocol === "https:" && page.hostname === "commons.wikimedia.org" &&
      !page.username && !page.password && !page.search && !page.hash &&
      pagePath.startsWith("/wiki/File:");
  } catch { return false; }
}

async function requestJson(fetchImpl, url) {
  const response = await fetchImpl(url, {
    headers: { Accept: "application/json", "User-Agent": "VKMuzicX/1.0 (Telegram Mini App)" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Wikimedia Commons API ${response.status}`);
  const data = await response.json();
  if (data?.error) throw new Error(String(data.error.code || "Wikimedia Commons API error"));
  return data;
}

async function isPlayable(fetchImpl, track) {
  try {
    const response = await fetchImpl(track.upstreamUrl, {
      headers: { Range: "bytes=0-1", Accept: "audio/*", "User-Agent": "VKMuzicX/1.0 (Telegram Mini App)" },
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const contentType = (response.headers.get("content-type") || "").split(";")[0].toLowerCase();
    const contentRange = response.headers.get("content-range") || "";
    try { await response.body?.cancel(); } catch { /* ignore */ }
    return response.status === 206 && /^bytes 0-1\/\d+$/i.test(contentRange) && contentType.startsWith("audio/");
  } catch { return false; }
}

function makeTrack(page) {
  const info = page?.imageinfo?.[0];
  if (!info || String(info.mediatype || "").toUpperCase() !== "AUDIO" || !String(info.mime || "").toLowerCase().startsWith("audio/")) return null;
  const mediaUrl = cleanMediaUrl(info.url);
  const pageUrl = cleanMediaUrl(info.descriptionurl);
  if (!isWikimediaAudioTarget(mediaUrl, pageUrl)) return null;
  const license = licenseInfo(info.extmetadata);
  if (!license) return null;
  const duration = Math.round(Number(info.duration) || 0);
  if (duration < MIN_SECONDS) return null;
  const title = plainText(info.extmetadata?.ObjectName?.value) || plainText(page.title?.replace(/^File:/, ""));
  if (!title) return null;
  const performer = plainText(info.extmetadata?.Artist?.value) || plainText(info.extmetadata?.Credit?.value);
  const extension = mediaUrl.split(".").at(-1).toUpperCase();
  return {
    id: `wikimedia:${page.pageid}`,
    key: String(page.pageid),
    title,
    performer,
    duration,
    license: license.label,
    licenseUrl: license.url,
    pageUrl,
    upstreamUrl: mediaUrl,
    source: "Wikimedia Commons",
    sourceKey: "wikimedia",
    quality: `${extension} · ${info.mime}`,
    fileSize: Number(info.size) || null,
    external: true,
  };
}

export async function searchWikimedia(rawQuery, fetchImpl = fetch) {
  const query = String(rawQuery || "").normalize("NFKC").replace(/[\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  if (query.length < 2) return { query: "", tracks: [] };

  const searchParams = new URLSearchParams({
    action: "query", list: "search", srsearch: `filetype:audio ${query}`,
    srnamespace: "6", srlimit: String(SEARCH_LIMIT), srprop: "snippet",
    format: "json", formatversion: "2",
  });
  const search = await requestJson(fetchImpl, `${API_URL}?${searchParams}`);
  const titles = [...new Set((search?.query?.search || [])
    .map(item => String(item.title || ""))
    .filter(title => /^File:[^\r\n|]{1,250}$/i.test(title)))]
    .slice(0, SEARCH_LIMIT);
  if (!titles.length) return { query, tracks: [] };

  const infoParams = new URLSearchParams({
    action: "query", titles: titles.join("|"), prop: "imageinfo",
    iiprop: "url|size|mime|mediatype|extmetadata",
    iiextmetadatafilter: "ObjectName|Artist|Credit|LicenseShortName|LicenseUrl",
    format: "json", formatversion: "2",
  });
  const details = await requestJson(fetchImpl, `${API_URL}?${infoParams}`);
  const candidates = (details?.query?.pages || []).map(makeTrack).filter(Boolean).slice(0, MAX_RESULTS);
  const playable = await Promise.all(candidates.map(track => isPlayable(fetchImpl, track)));
  return { query, tracks: candidates.filter((_, index) => playable[index]) };
}
