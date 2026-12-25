import test from "node:test";
import assert from "node:assert/strict";
import { searchYouTube, parseIsoDuration, cleanYtQuery, isVariant, titleCore } from "../youtube.js";
import worker from "../worker.js";
import { BOT_TOKEN, signedInitData, post } from "./helpers/telegram.js";

const searchItems = ["aaaaaaaaaaa", "bbbbbbbbbbb", "ccccccccccc", "ddddddddddd", "eeeeeeeeeee", "bad id"].map(id => ({ id: { videoId: id } }));
const videoItems = [
  { id: "aaaaaaaaaaa", snippet: { title: "Song &amp; Co", channelTitle: "Artist - Topic", liveBroadcastContent: "none" }, contentDetails: { duration: "PT3M25S" }, status: { embeddable: true, privacyStatus: "public" } },
  { id: "bbbbbbbbbbb", snippet: { title: "Short", channelTitle: "X", liveBroadcastContent: "none" }, contentDetails: { duration: "PT10S" }, status: { embeddable: true, privacyStatus: "public" } },
  { id: "ccccccccccc", snippet: { title: "Not embeddable", channelTitle: "X", liveBroadcastContent: "none" }, contentDetails: { duration: "PT3M" }, status: { embeddable: false, privacyStatus: "public" } },
  { id: "ddddddddddd", snippet: { title: "Live", channelTitle: "X", liveBroadcastContent: "live" }, contentDetails: { duration: "PT3M" }, status: { embeddable: true, privacyStatus: "public" } },
  { id: "eeeeeeeeeee", snippet: { title: "Long mix", channelTitle: "X", liveBroadcastContent: "none" }, contentDetails: { duration: "PT2H" }, status: { embeddable: true, privacyStatus: "public" } },
];
function fakeYt(calls, { fail } = {}) {
  return async url => {
    calls.push(url);
    if (fail) return new Response(JSON.stringify({ error: { errors: [{ reason: fail }] } }), { status: 403 });
    const u = new URL(url);
    if (u.pathname.endsWith("/search")) return Response.json({ items: searchItems });
    return Response.json({ items: videoItems });
  };
}

test("длительность ISO и очистка запроса", () => {
  assert.equal(parseIsoDuration("PT3M25S"), 205);
  assert.equal(parseIsoDuration("PT1H2M3S"), 3723);
  assert.equal(parseIsoDuration("junk"), 0);
  assert.equal(cleanYtQuery("  Gaybulla   <script> "), "Gaybulla script");
  assert.equal(cleanYtQuery("a"), "");
});

test("поиск: метаданные, фильтры, ключ только в запросе к Google", async () => {
  const calls = [];
  const { tracks } = await searchYouTube("artist", "SECRET_KEY", fakeYt(calls));
  assert.equal(tracks.length, 1);
  assert.deepEqual(tracks[0], {
    videoId: "aaaaaaaaaaa", title: "Song & Co", performer: "Artist", duration: 205,
    thumbnail: "https://i.ytimg.com/vi/aaaaaaaaaaa/mqdefault.jpg", pageUrl: "https://www.youtube.com/watch?v=aaaaaaaaaaa",
  });
  assert.equal(calls.length, 2);
  assert.ok(calls.every(u => u.startsWith("https://www.googleapis.com/youtube/v3/") && u.includes("key=SECRET_KEY")));
  assert.ok(!calls.some(u => u.includes("bad%20id")));
});

test("поиск: без ключа и при исчерпании квоты", async () => {
  await assert.rejects(searchYouTube("artist", "", fakeYt([])), { code: "yt_disabled" });
  await assert.rejects(searchYouTube("artist", "k", fakeYt([], { fail: "quotaExceeded" })), { code: "yt_quota", status: 429 });
  await assert.rejects(searchYouTube("artist", "k", fakeYt([], { fail: "forbidden" })), { code: "yt_unavailable" });
});

test("Worker: /api/yt/search требует авторизацию, не раскрывает ключ", async t => {
  const { createD1 } = await import("./helpers/d1.js");
  const env = { DB: createD1(), BOT_TOKEN, MINI_APP_URL: "https://app.test", YOUTUBE_API_KEY: "SECRET_KEY" };
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = fakeYt([]);
  const user = { id: 5, first_name: "U" };
  const anon = await worker.fetch(post("/api/yt/search", { initData: "bad", query: "artist" }), env);
  assert.equal(anon.status, 401);
  const ok = await worker.fetch(post("/api/yt/search", { initData: await signedInitData(user), query: "artist" }), env);
  assert.equal(ok.status, 200);
  const text = JSON.stringify(await ok.json());
  assert.ok(text.includes("aaaaaaaaaaa") && !text.includes("SECRET_KEY"));
  const off = await worker.fetch(post("/api/yt/search", { initData: await signedInitData(user), query: "other song" }), { ...env, YOUTUBE_API_KEY: undefined });
  assert.equal(off.status, 503);
  assert.equal((await off.json()).code, "yt_disabled");
});

test("двойники: каверы и ремиксы скрыты, если их не искали; дубли схлопнуты; «похожие» без той же песни", async () => {
  assert.equal(isVariant("Sevgi (Remix)", "sevgi"), true);
  assert.equal(isVariant("Sevgi cover by X", "sevgi"), true);
  assert.equal(isVariant("Sevgi remix", "sevgi remix"), false);
  assert.equal(isVariant("Discovery", "x"), false);
  assert.equal(titleCore("Sevgi (Official Video) [HD]"), "sevgi");
  const mk = (id, title) => ({ id, snippet: { title, channelTitle: "Ali", liveBroadcastContent: "none" }, contentDetails: { duration: "PT3M" }, status: { embeddable: true, privacyStatus: "public" } });
  const ids = ["aaaaaaaaaaa", "bbbbbbbbbbb", "ccccccccccc", "ddddddddddd", "eeeeeeeeeee"];
  const titles = ["Sevgi", "Sevgi (Official Video)", "Sevgi Remix", "Sevgi cover", "Boshqa qo'shiq"];
  const fake = async url => new URL(url).pathname.endsWith("/search")
    ? Response.json({ items: ids.map(id => ({ id: { videoId: id } })) })
    : Response.json({ items: ids.map((id, i) => mk(id, titles[i])) });
  const plain = await searchYouTube("sevgi", "k", fake);
  assert.deepEqual(plain.tracks.map(t => t.title), ["Sevgi", "Boshqa qo'shiq"]);
  const similar = await searchYouTube("Ali", "k", fake, { exclude: "Sevgi" });
  assert.deepEqual(similar.tracks.map(t => t.title), ["Boshqa qo'shiq"]);
});
