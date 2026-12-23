import test from "node:test";
import assert from "node:assert/strict";
import { searchArchive, cleanQuery, parseLength, licenseLabel } from "../archive.js";
import worker from "../worker.js";
import { BOT_TOKEN, signedInitData, post } from "./helpers/telegram.js";

const CC_BY = "http://creativecommons.org/licenses/by/4.0/";
const docs = [
  { identifier: "good-item", title: "Good Album", creator: "Band A", licenseurl: CC_BY },
  { identifier: "nc-item", title: "NC Album", creator: "Band B", licenseurl: "http://creativecommons.org/licenses/by-nc/3.0/" },
  { identifier: "restricted", title: "Restricted", creator: "Band C", licenseurl: CC_BY },
  { identifier: "broken", title: "Broken links", creator: "Band D", licenseurl: "https://creativecommons.org/publicdomain/zero/1.0/" },
  { identifier: "bad id!", title: "x", licenseurl: CC_BY },
];
const metas = {
  "good-item": { metadata: { title: "Good Album", creator: "Band A", licenseurl: CC_BY }, files: [
    { name: "01 Song One.mp3", format: "VBR MP3", length: "215.4", title: "Song One" },
    { name: "02 Song Two.mp3", format: "VBR MP3", length: "3:05" },
    { name: "short.mp3", format: "VBR MP3", length: "30" },
    { name: "nolength.mp3", format: "VBR MP3" },
    { name: "preview.mp3", format: "MP3 Sample", length: "30" },
    { name: "cover.jpg", format: "JPEG", length: "" },
    { name: "../evil.mp3", format: "VBR MP3", length: "200" },
    { name: "private.mp3", format: "VBR MP3", length: "200", private: "true" },
  ] },
  "nc-item": { metadata: { title: "NC Album", licenseurl: "http://creativecommons.org/licenses/by-nc/3.0/" }, files: [{ name: "nc.mp3", format: "VBR MP3", length: "200" }] },
  restricted: { metadata: { "access-restricted-item": "true", licenseurl: CC_BY }, files: [{ name: "a.mp3", format: "VBR MP3", length: "200" }] },
  broken: { metadata: { title: "Broken links", creator: "Band D", licenseurl: "https://creativecommons.org/publicdomain/zero/1.0/" }, files: [{ name: "gone.mp3", format: "VBR MP3", length: "200" }] },
};

function fakeArchive(calls = []) {
  return async (url, init = {}) => {
    const u = String(url);
    calls.push(u);
    if (u.startsWith("https://archive.org/advancedsearch.php")) return Response.json({ response: { docs } });
    if (u.startsWith("https://archive.org/metadata/")) {
      const id = u.split("/metadata/")[1];
      return metas[id] ? Response.json(metas[id]) : new Response("{}", { status: 404 });
    }
    if (u.startsWith("https://archive.org/download/")) {
      if (u.includes("gone.mp3")) return new Response("<html>not found</html>", { status: 404, headers: { "content-type": "text/html" } });
      return new Response("ID3", { status: 206, headers: { "content-type": "audio/mpeg" } });
    }
    throw new Error("unexpected " + u);
  };
}

test("запрос очищается от служебных символов Lucene", () => {
  assert.equal(cleanQuery('AC/DC  OR (title:"x")*'), "AC DC OR title x");
  assert.equal(cleanQuery("a"), "");
  assert.equal(cleanQuery("   "), "");
});

test("длительность: секунды и mm:ss; лицензии: только PD/CC0/BY/BY-SA", () => {
  assert.equal(parseLength("215.4"), 215.4);
  assert.equal(parseLength("3:05"), 185);
  assert.equal(parseLength("1:02:03"), 3723);
  assert.equal(parseLength(undefined), 0);
  assert.equal(licenseLabel(CC_BY), "CC BY");
  assert.equal(licenseLabel(["x", "https://creativecommons.org/licenses/by-sa/3.0/"]), "CC BY-SA");
  assert.equal(licenseLabel("http://creativecommons.org/licenses/by-nc-nd/3.0/"), null);
  assert.equal(licenseLabel("http://creativecommons.org/licenses/by-nd/3.0/"), null);
  assert.equal(licenseLabel(undefined), null);
});

test("поиск: только открытая лицензия, полные песни с длительностью, рабочие ссылки", async () => {
  const calls = [];
  const { tracks, query } = await searchArchive("band a", fakeArchive(calls));
  assert.equal(query, "band a");
  assert.deepEqual(tracks.map(t => [t.title, t.performer, t.duration, t.license]), [
    ["Song One", "Band A", 215, "CC BY"],
    ["Good Album", "Band A", 185, "CC BY"],
  ]);
  assert.equal(tracks[0].streamUrl, "https://archive.org/download/good-item/01%20Song%20One.mp3");
  assert.equal(tracks[0].pageUrl, "https://archive.org/details/good-item");
  assert.ok(!calls.some(u => u.includes("nc-item") || u.includes("bad%20id") || u.includes("restricted/")) || !calls.some(u => u.includes("/download/restricted")));
  assert.ok(!JSON.stringify(tracks).includes("gone.mp3"), "недоступный файл не показывается");
  assert.ok(!JSON.stringify(tracks).includes("nc.mp3"), "NC-лицензия не показывается");
  assert.ok(!JSON.stringify(tracks).includes("a.mp3"), "ограниченный доступ не показывается");
  assert.ok(!JSON.stringify(tracks).includes("evil"));
  assert.ok(!JSON.stringify(tracks).includes("private"));
  const search = decodeURIComponent(calls[0]);
  assert.match(search, /mediatype:audio/);
  assert.doesNotMatch(search, /AND OR/);
});

test("если архив недоступен — ошибка, а не пустые ссылки; пустой запрос не ходит в сеть", async () => {
  await assert.rejects(searchArchive("band", async () => new Response("", { status: 503 })));
  let called = 0;
  assert.deepEqual(await searchArchive("?", async () => { called++; return new Response(); }), { query: "", tracks: [] });
  assert.equal(called, 0);
});

test("маршрут /api/ia/search: отдаёт результаты, при сбое архива даёт 502 и не ломает остальное", async t => {
  const { createD1 } = await import("./helpers/d1.js");
  const env = { DB: createD1(), BOT_TOKEN, MINI_APP_URL: "https://app.test" };
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = fakeArchive();
  const user = { id: 5, first_name: "U" };
  const ok = await worker.fetch(post("/api/ia/search", { initData: await signedInitData(user), query: "band a" }), env);
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).tracks.length, 2);
  const noAuth = await worker.fetch(post("/api/ia/search", { initData: "bad", query: "band a" }), env);
  assert.equal(noAuth.status, 401);
  globalThis.fetch = async () => new Response("", { status: 500 });
  const failed = await worker.fetch(post("/api/ia/search", { initData: await signedInitData(user), query: "other" }), env);
  assert.equal(failed.status, 502);
  const normal = await worker.fetch(post("/api/search", { initData: await signedInitData(user), query: "x" }), env);
  assert.equal(normal.status, 200);
});
