// ccMixter Query API adapter: only full, working MP3 files under reusable CC licenses.
import { cleanQuery, licenseLabel, parseLength } from "./archive.js";

const API_URL = "https://ccmixter.org/api/query";
const MAX_PER_LICENSE = 8;
const MAX_TRACKS = 8;
const MIN_SECONDS = 45;
const TIMEOUT_MS = 7000;
const LICENSE_FILTERS = ["by", "sa", "pd"];

function isAllowedMediaUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "ccmixter.org" &&
      !url.username && !url.password && !url.search && !url.hash &&
      /^\/content\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.() -]+\.mp3$/i.test(decodeURIComponent(url.pathname));
  } catch { return false; }
}

function isAllowedPageUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "ccmixter.org" &&
      !url.username && !url.password && !url.search && !url.hash &&
      /^\/files\/[A-Za-z0-9_.-]+\/\d+\/?$/.test(url.pathname);
  } catch { return false; }
}

async function json(fetchImpl, url) {
  const response = await fetchImpl(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`ccMixter API ${response.status}`);
  const data = await response.json();
  if (!Array.isArray(data)) throw new Error("ccMixter API returned an unexpected shape");
  return data;
}

async function isPlayable(fetchImpl, fileUrl, pageUrl) {
  try {
    const response = await fetchImpl(fileUrl, {
      headers: { Range: "bytes=0-1", Referer: pageUrl, Accept: "audio/mpeg" },
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const type = (response.headers.get("content-type") || "").toLowerCase();
    try { await response.body?.cancel(); } catch { /* ignored */ }
    return (response.status === 200 || response.status === 206) && type.startsWith("audio/");
  } catch { return false; }
}

function qualityLabel(info) {
  return [info.br, "MP3", info.sr ? `${info.sr} Hz` : "", info.ch || ""].filter(Boolean).join(" · ").replace("44k Hz", "44 kHz");
}

export async function searchCcMixter(rawQuery, fetchImpl = fetch) {
  const query = cleanQuery(rawQuery);
  if (!query) return { query: "", tracks: [] };

  const settled = await Promise.allSettled(LICENSE_FILTERS.map(async lic => {
    const params = new URLSearchParams({
      f: "json", dataview: "upload_list_wide", search: query,
      search_type: "any", lic, limit: String(MAX_PER_LICENSE),
    });
    return json(fetchImpl, `${API_URL}?${params}`);
  }));
  const successful = settled.filter(result => result.status === "fulfilled").map(result => result.value);
  if (!successful.length) throw settled.find(result => result.status === "rejected")?.reason || new Error("ccMixter search failed");

  const seenFiles = new Set();
  const candidates = [];
  for (const rows of successful) {
    for (const upload of rows) {
      const license = licenseLabel(upload.license_url);
      const pageUrl = upload.file_page_url;
      if (!license || !isAllowedPageUrl(pageUrl)) continue;
      for (const file of upload.files || []) {
        const info = file.file_format_info || {};
        const extra = file.file_extra || {};
        const ext = String(info["default-ext"] || file.file_nicname || "").toLowerCase();
        if (info["media-type"] !== "audio" || ext !== "mp3") continue;
        if (extra.type === "preview" || extra.ccud === "preview") continue;
        if (!isAllowedMediaUrl(file.download_url)) continue;
        const duration = Math.round(parseLength(info.ps));
        if (duration < MIN_SECONDS) continue;
        const key = `${upload.upload_id}:${file.file_id}`;
        if (seenFiles.has(key)) continue;
        seenFiles.add(key);
        candidates.push({
          id: `ccmixter:${key}`,
          key,
          title: String(upload.upload_name || file.file_name || "Untitled").slice(0, 120),
          performer: String(upload.user_real_name || upload.user_name || "").slice(0, 120),
          duration,
          license,
          licenseUrl: upload.license_url,
          pageUrl,
          upstreamUrl: file.download_url,
          source: "ccMixter",
          sourceKey: "ccmixter",
          quality: qualityLabel(info),
          fileSize: Number(file.file_rawsize) || null,
          external: true,
          _pageUrl: pageUrl,
        });
        if (candidates.length >= MAX_TRACKS) break;
      }
      if (candidates.length >= MAX_TRACKS) break;
    }
    if (candidates.length >= MAX_TRACKS) break;
  }

  const playable = await Promise.all(candidates.map(track => isPlayable(fetchImpl, track.upstreamUrl, track._pageUrl)));
  const tracks = candidates.filter((_, index) => playable[index]).map(({ _pageUrl, ...track }) => track);
  return { query, tracks, partial: successful.length !== settled.length };
}
