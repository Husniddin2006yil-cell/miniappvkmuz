// Поиск обложек во внешних каталогах (Deezer → iTunes). Храним только ссылку, не картинку.
const ALLOWED_HOSTS = [/\.dzcdn\.net$/i, /\.mzstatic\.com$/i];

export function isAllowedCoverUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && ALLOWED_HOSTS.some(rule => rule.test(url.hostname));
  } catch { return false; }
}

const norm = value => String(value || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

// Возвращает { url } (может быть null, если ничего не нашли) или { error: true }, если каталог не ответил.
export async function findCoverUrl(performer, title, fetchFn = fetch) {
  const query = `${performer || ""} ${title || ""}`.trim().slice(0, 150);
  if (!query) return { url: null };
  let failed = false;
  try {
    const response = await fetchFn(`https://api.deezer.com/search?q=${encodeURIComponent(query)}&limit=5`, { headers: { accept: "application/json" } });
    if (response.ok) {
      const items = (await response.json())?.data || [];
      const wanted = norm(performer);
      const best = (wanted && items.find(item => norm(item.artist?.name) && (wanted.includes(norm(item.artist.name)) || norm(item.artist.name).includes(wanted)))) || items[0];
      const url = best?.album?.cover_xl || best?.album?.cover_big;
      if (isAllowedCoverUrl(url)) return { url };
    } else failed = true;
  } catch { failed = true; }
  try {
    const response = await fetchFn(`https://itunes.apple.com/search?term=${encodeURIComponent(query)}&media=music&entity=song&limit=5`, { headers: { accept: "application/json" } });
    if (response.ok) {
      const art = (await response.json())?.results?.find(item => item.artworkUrl100)?.artworkUrl100;
      const url = art ? art.replace(/\/\d+x\d+bb\./, "/600x600bb.") : null;
      if (isAllowedCoverUrl(url)) return { url };
    } else failed = true;
  } catch { failed = true; }
  return failed ? { error: true } : { url: null };
}
