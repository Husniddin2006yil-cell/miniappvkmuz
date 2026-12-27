import test from "node:test";
import assert from "node:assert/strict";
import { findCoverUrl, isAllowedCoverUrl } from "../covers.js";

const json = body => ({ ok: true, json: async () => body });

test("Deezer: берём обложку исполнителя, предпочитая совпадение по имени", async () => {
  const fetchFn = async () => json({ data: [
    { artist: { name: "Other" }, album: { cover_xl: "https://cdn-images.dzcdn.net/images/cover/other/1000x1000.jpg" } },
    { artist: { name: "Imagine Dragons" }, album: { cover_xl: "https://cdn-images.dzcdn.net/images/cover/ok/1000x1000.jpg" } },
  ] });
  assert.match((await findCoverUrl("Imagine Dragons", "Believer", fetchFn)).url, /\/ok\//);
});

test("Deezer пуст → iTunes, ссылка увеличивается до 600x600", async () => {
  const fetchFn = async url => url.includes("deezer")
    ? json({ data: [] })
    : json({ results: [{ artworkUrl100: "https://is1-ssl.mzstatic.com/image/thumb/x/100x100bb.jpg" }] });
  assert.equal((await findCoverUrl("A", "B", fetchFn)).url, "https://is1-ssl.mzstatic.com/image/thumb/x/600x600bb.jpg");
});

test("ничего не найдено → url null; сбой каталога → error (не кэшируем)", async () => {
  assert.deepEqual(await findCoverUrl("A", "B", async () => json({ data: [], results: [] })), { url: null });
  assert.deepEqual(await findCoverUrl("A", "B", async () => ({ ok: false })), { error: true });
  assert.deepEqual(await findCoverUrl("A", "B", async () => { throw new Error("net"); }), { error: true });
});

test("разрешены только https-адреса Deezer и Apple CDN", () => {
  assert.equal(isAllowedCoverUrl("https://cdn-images.dzcdn.net/a.jpg"), true);
  assert.equal(isAllowedCoverUrl("http://cdn-images.dzcdn.net/a.jpg"), false);
  assert.equal(isAllowedCoverUrl("https://evil.example/a.jpg"), false);
  assert.equal(isAllowedCoverUrl("https://dzcdn.net.evil.com/a.jpg"), false);
});

// --- /api/cover: каталог → кэш → запасная миниатюра ---
import worker from "../worker.js";
import { BOT_TOKEN, signedInitData, post } from "./helpers/telegram.js";
import { installEmptyOpenCatalogs } from "./helpers/open-catalogs.js";
let createD1 = null;
try { ({ createD1 } = await import("./helpers/d1.js")); } catch { /* node:sqlite недоступен */ }
const it = createD1 ? test : test.skip;

it("/api/cover берёт обложку из Deezer, кэширует ссылку и второй раз не ищет", async t => {
  const db = createD1();
  db.sqlite.prepare("INSERT INTO tracks (id, file_unique_id, file_id, title, performer, duration, search_text, added_at) VALUES (1, 'U1', 'F1', 'Believer', 'Imagine Dragons', 200, 'believer imagine dragons', 1)").run();
  installEmptyOpenCatalogs(t);
  const realFetch = globalThis.fetch;
  let searches = 0;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.startsWith("https://api.deezer.com/")) { searches++; return new Response(JSON.stringify({ data: [{ artist: { name: "Imagine Dragons" }, album: { cover_xl: "https://cdn-images.dzcdn.net/images/cover/ok/1000x1000.jpg" } }] }), { status: 200 }); }
    if (url.startsWith("https://cdn-images.dzcdn.net/")) return new Response("IMG", { status: 200, headers: { "Content-Type": "image/jpeg" } });
    return realFetch(input, init);
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const env = { DB: db, BOT_TOKEN };
  const search = await worker.fetch(post("/api/search", { initData: await signedInitData(), query: "believer" }), env);
  const coverUrl = (await search.json()).tracks[0].coverUrl;
  assert.ok(coverUrl);
  for (let i = 0; i < 2; i++) {
    const response = await worker.fetch(new Request(coverUrl), env);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "IMG");
  }
  assert.equal(searches, 1, "ссылка закэширована");
  assert.equal(db.sqlite.prepare("SELECT url FROM track_cover_ext WHERE track_id = 1").get().url.includes("dzcdn.net"), true);
});
