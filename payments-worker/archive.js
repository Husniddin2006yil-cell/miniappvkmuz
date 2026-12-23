// Internet Archive как дополнительный источник: только аудио с открытой лицензией, только рабочие файлы.
// Публичные API без ключа: advancedsearch.php (поиск) и /metadata/<id> (список файлов с длительностью).

const SEARCH_URL = "https://archive.org/advancedsearch.php";
const META_URL = "https://archive.org/metadata/";
const DOWNLOAD_URL = "https://archive.org/download/";
const MAX_ITEMS = 12;
const MAX_TRACKS = 20;
const MAX_PER_ITEM = 3;
const MIN_SECONDS = 45; // короче — это превью/отрывок, а не песня
const TIMEOUT_MS = 6000;

// Разрешены: Public Domain (CC0 / Mark) и CC BY / CC BY-SA. NC и ND не берём: в приложении есть реклама и эффекты.
const LICENSES = [
  { re: /^https?:\/\/creativecommons\.org\/publicdomain\/zero\//i, label: "CC0" },
  { re: /^https?:\/\/creativecommons\.org\/publicdomain\/mark\//i, label: "Public Domain" },
  { re: /^https?:\/\/creativecommons\.org\/licenses\/by-sa\//i, label: "CC BY-SA" },
  { re: /^https?:\/\/creativecommons\.org\/licenses\/by\//i, label: "CC BY" },
];

export function licenseLabel(value) {
  const urls = Array.isArray(value) ? value : [value];
  for (const url of urls) {
    const hit = LICENSES.find(l => typeof url === "string" && l.re.test(url));
    if (hit) return hit.label;
  }
  return null;
}

export function cleanQuery(raw) {
  const words = String(raw || "")
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}\s'-]/gu, " ")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 6);
  const text = words.join(" ").slice(0, 80);
  return text.length >= 2 ? text : "";
}

export function parseLength(value) {
  if (value === undefined || value === null || value === "") return 0;
  const text = String(value);
  if (text.includes(":")) {
    return text.split(":").reduce((sum, part) => sum * 60 + (Number(part) || 0), 0);
  }
  const n = Number(text);
  return Number.isFinite(n) ? n : 0;
}

const first = value => (Array.isArray(value) ? value[0] : value);
const safeId = id => /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(id || "");
const safeName = name => typeof name === "string" && name.length > 0 && name.length < 300 && !name.includes("..") && /\.mp3$/i.test(name);

export function streamUrl(identifier, name) {
  return `${DOWNLOAD_URL}${identifier}/${name.split("/").map(encodeURIComponent).join("/")}`;
}

async function getJson(fetchImpl, url) {
  const response = await fetchImpl(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`archive ${response.status}`);
  return response.json();
}

// Проверка, что файл действительно отдаётся как аудио (иначе ссылку не показываем).
async function isPlayable(fetchImpl, url) {
  try {
    const response = await fetchImpl(url, { headers: { Range: "bytes=0-1" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const type = (response.headers.get("content-type") || "").toLowerCase();
    try { await response.body?.cancel(); } catch { /* не важно */ }
    return (response.status === 200 || response.status === 206) && (type.startsWith("audio/") || type === "application/octet-stream");
  } catch {
    return false;
  }
}

function itemTracks(item, meta) {
  const metadata = meta?.metadata || {};
  if (meta?.is_dark || metadata["access-restricted-item"] === "true" || metadata["access-restricted-item"] === true) return [];
  // Лицензия проверяется ещё раз по данным самого объекта.
  const license = licenseLabel(metadata.licenseurl) || licenseLabel(item.licenseurl);
  if (!license) return [];
  const result = [];
  for (const file of meta.files || []) {
    if (!safeName(file.name) || file.private === "true") continue;
    const format = String(file.format || "");
    if (!/mp3/i.test(format) || /sample/i.test(format) || /\.sample\./i.test(file.name)) continue;
    const duration = Math.round(parseLength(file.length));
    if (duration < MIN_SECONDS) continue; // нет длительности или это отрывок
    result.push({
      key: `${item.identifier}/${file.name}`,
      identifier: item.identifier,
      title: String(file.title || first(metadata.title) || item.identifier).slice(0, 120),
      performer: String(file.creator || first(metadata.creator) || first(item.creator) || "").slice(0, 120),
      duration,
      license,
      licenseUrl: String(metadata.licenseurl || item.licenseurl || ""),
      pageUrl: `https://archive.org/details/${item.identifier}`,
      streamUrl: streamUrl(item.identifier, file.name),
      source: "Internet Archive",
      sourceKey: "ia",
      quality: String(file.format || "MP3").slice(0, 80),
      fileSize: Number(file.size) || null,
      external: true,
      _name: file.name,
    });
  }
  // предпочитаем «VBR MP3», затем остальные; не больше MAX_PER_ITEM с одного объекта
  result.sort((a, b) => a._name.localeCompare(b._name, undefined, { numeric: true }));
  const seen = new Set();
  return result.filter(t => {
    const k = `${t.title}|${t.duration}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  }).slice(0, MAX_PER_ITEM);
}

export async function searchArchive(rawQuery, fetchImpl = fetch) {
  const query = cleanQuery(rawQuery);
  if (!query) return { query: "", tracks: [] };
  const q = `(title:(${query}) OR creator:(${query})) AND mediatype:audio AND licenseurl:(*creativecommons.org*)`;
  const params = new URLSearchParams({ q, rows: "40", page: "1", output: "json", sort: "downloads desc" });
  for (const field of ["identifier", "title", "creator", "licenseurl"]) params.append("fl[]", field);
  const search = await getJson(fetchImpl, `${SEARCH_URL}?${params}`);
  const items = (search?.response?.docs || [])
    .filter(doc => safeId(doc.identifier) && licenseLabel(doc.licenseurl))
    .slice(0, MAX_ITEMS);

  const metas = await Promise.all(items.map(item => getJson(fetchImpl, `${META_URL}${item.identifier}`).catch(() => null)));
  const candidates = [];
  items.forEach((item, i) => { if (metas[i]) candidates.push(...itemTracks(item, metas[i])); });

  const limited = candidates.slice(0, MAX_TRACKS);
  const ok = await Promise.all(limited.map(track => isPlayable(fetchImpl, track.streamUrl)));
  const tracks = limited.filter((_, i) => ok[i]).map(({ _name, ...track }) => track);
  return { query, tracks };
}
