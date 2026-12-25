const API_ORIGIN = "https://api.audius.co";
const API_BASE = `${API_ORIGIN}/v1`;
const OML_URL = "https://audius.org/open-music-license.pdf";
const AUDIO_MEDIA_HOST = "validator.eeba4a6ca56a0d87af802270217c2a51.r2.cloudflarestorage.com";
const MAX_RESULTS = 20;
const MIN_DURATION_SECONDS = 45;
const TIMEOUT_MS = 8_000;
const MAX_REDIRECTS = 3;
const AUDIO_ID = /^[A-Za-z0-9_-]{1,128}$/;

export class AudiusError extends Error {
  constructor(status, code = "audius_unavailable") {
    super(`Audius request failed (${status})`);
    this.status = status;
    this.code = code;
  }
}

export function cleanAudiusQuery(raw) {
  const text = String(raw || "")
    .normalize("NFKC")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100);
  return [...text].length >= 2 ? text : "";
}

export function isAudiusPageUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      (url.hostname === "audius.co" || url.hostname === "www.audius.co") &&
      !url.username && !url.password && !url.port && !url.search && !url.hash &&
      url.pathname.length > 1 && url.pathname.length <= 500;
  } catch {
    return false;
  }
}

function normalizeAudiusPageUrl(value) {
  const raw = String(value || "").trim();
  const candidate = raw.startsWith("/") && !raw.startsWith("//")
    ? `https://audius.co${raw}`
    : raw;
  if (!isAudiusPageUrl(candidate)) return "";
  try { return new URL(candidate).toString(); } catch { return ""; }
}

export function isAudiusStreamUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "api.audius.co" &&
      !url.username && !url.password && !url.port && !url.search && !url.hash &&
      /^\/v1\/tracks\/[A-Za-z0-9_-]{1,128}\/stream$/.test(url.pathname);
  } catch {
    return false;
  }
}

export function isSafeAudiusRedirect(value) {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    const trustedHost = host === "audius.co" || host.endsWith(".audius.co") ||
      host === "cultur3.network" || host.endsWith(".cultur3.network") ||
      host === AUDIO_MEDIA_HOST;
    return url.protocol === "https:" && trustedHost && !url.username && !url.password &&
      (!url.port || url.port === "443") && !url.hash;
  } catch {
    return false;
  }
}

function toAudiusTrack(row) {
  if (!row || typeof row !== "object") return null;
  const id = String(row.id || "");
  const title = String(row.title || "").trim().slice(0, 200);
  const performer = String(row.user?.name || row.user?.handle || "").trim().slice(0, 200);
  const duration = Math.round(Number(row.duration) || 0);
  const pageUrl = normalizeAudiusPageUrl(row.permalink);
  const licenseMeta = String(row.license || "").toLowerCase();
  if (!AUDIO_ID.test(id) || !title || !performer || duration < MIN_DURATION_SECONDS ||
      row.is_streamable === false || row.is_stream_gated === true || row.is_download_gated === true ||
      row.is_unlisted === true || row.is_delete === true || row.is_available === false ||
      /non[-_\s]?commercial|cc[-_\s]?by[-_\s]?nc/.test(licenseMeta) || !pageUrl) return null;

  const streamPath = `/v1/tracks/${encodeURIComponent(id)}/stream`;
  return {
    id: `audius:${id}`,
    title,
    performer,
    duration,
    source: "Audius",
    sourceKey: "audius",
    quality: "MP3",
    license: "Audius Open Music License",
    licenseUrl: OML_URL,
    copyrightNotice: `© ${performer}. Streamed under the Audius Open Music License.`,
    pageUrl,
    upstreamUrl: `${API_ORIGIN}${streamPath}`,
    external: true,
  };
}

export async function searchAudius(rawQuery, env = {}, fetchImpl = fetch) {
  const query = cleanAudiusQuery(rawQuery);
  if (!query) return { query: "", tracks: [], skipped: true };

  const url = new URL(`${API_BASE}/tracks/search`);
  url.searchParams.set("query", query);
  url.searchParams.set("limit", String(MAX_RESULTS));
  url.searchParams.set("sort_method", "relevant");
  const headers = new Headers({ Accept: "application/json" });
  const bearer = String(env.AUDIUS_API_BEARER_TOKEN || "").trim();
  if (bearer) headers.set("Authorization", `Bearer ${bearer}`);

  let response;
  try {
    response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new AudiusError(502);
  }
  if (!response.ok) throw new AudiusError(response.status);
  const payload = await response.json();
  const rows = Array.isArray(payload?.data) ? payload.data : [];
  const tracks = [];
  const seen = new Set();
  for (const row of rows) {
    const track = toAudiusTrack(row);
    if (!track || seen.has(track.id)) continue;
    seen.add(track.id);
    tracks.push(track);
    if (tracks.length >= MAX_RESULTS) break;
  }
  return { query, tracks };
}

export async function fetchAudiusStream({ upstreamUrl, method = "GET", range = "", apiKey = "", bearerToken = "" }, fetchImpl = fetch) {
  if (!isAudiusStreamUrl(upstreamUrl)) throw new AudiusError(400, "invalid_source");
  const initial = new URL(upstreamUrl);
  initial.searchParams.set("preview", "false");
  const key = String(apiKey || "").trim();
  if (key) initial.searchParams.set("api_key", key);

  let current = initial;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    const headers = new Headers({ Accept: "audio/mpeg" });
    if (range) headers.set("Range", range);
    if (current.hostname === "api.audius.co" && bearerToken) headers.set("Authorization", `Bearer ${bearerToken}`);

    let response;
    try {
      response = await fetchImpl(current, {
        method,
        headers,
        redirect: "manual",
        signal: AbortSignal.timeout(12_000),
      });
    } catch {
      throw new AudiusError(502);
    }

    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get("Location");
    try { await response.body?.cancel(); } catch { /* ignored */ }
    if (!location || redirects === MAX_REDIRECTS) throw new AudiusError(502);
    const next = new URL(location, current);
    if (!isSafeAudiusRedirect(next.toString())) throw new AudiusError(502);
    current = next;
  }
  throw new AudiusError(502);
}
