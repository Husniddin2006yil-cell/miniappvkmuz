import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";
import { BOT_TOKEN, signedInitData, post } from "./helpers/telegram.js";
import { createD1 } from "./helpers/d1.js";

const IA_LICENSE = "http://creativecommons.org/licenses/by/4.0/";
const CC_LICENSE = "http://creativecommons.org/licenses/by/4.0/";

function ccmixterTrack({ id, title, artist, name, duration = "3:05" }) {
  return {
    upload_id: id,
    upload_name: title,
    user_real_name: artist,
    user_name: artist.toLowerCase().replaceAll(" ", ""),
    file_page_url: `https://ccmixter.org/files/${artist.toLowerCase().replaceAll(" ", "")}/${id}`,
    license_url: CC_LICENSE,
    files: [{
      file_id: id + 1000,
      file_name: `${name}.mp3`,
      file_nicname: "mp3",
      download_url: `https://ccmixter.org/content/${artist.toLowerCase().replaceAll(" ", "")}/${name}.mp3`,
      file_rawsize: 200000,
      file_format_info: { "media-type": "audio", "default-ext": "mp3", ps: duration, br: "VBR", sr: "44k", ch: "stereo" },
      file_extra: { type: "original" },
    }],
  };
}

function setupFetch({ ccRows, failArchive = false, calls = [] }) {
  const iaDocs = [{ identifier: "ia-item", title: "Song", creator: "Artist", licenseurl: IA_LICENSE }];
  const ccDuplicate = ccmixterTrack({ id: 12, title: "Song", artist: "Artist", name: "artist-song", duration: "3:00" });
  const ccUnique = ccmixterTrack({ id: 13, title: "Mix", artist: "DJ", name: "dj-mix", duration: "3:05" });
  const rows = ccRows ?? [ccDuplicate, ccUnique];
  return async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url);
    const headers = new Headers(init.headers || {});
    calls.push({ url, init, headers });
    if (url.hostname === "archive.org" && url.pathname === "/advancedsearch.php") {
      if (failArchive) return new Response("down", { status: 503 });
      return Response.json({ response: { docs: iaDocs } });
    }
    if (url.hostname === "archive.org" && url.pathname === "/metadata/ia-item") {
      return Response.json({ metadata: { title: "Song", creator: "Artist", licenseurl: IA_LICENSE }, files: [{ name: "song.mp3", title: "Song", creator: "Artist", format: "VBR MP3", size: "5000000", length: "180" }] });
    }
    if (url.hostname === "archive.org" && url.pathname === "/download/ia-item/song.mp3") {
      return new Response("ID", { status: 206, headers: { "content-type": "audio/mpeg", "accept-ranges": "bytes", "content-range": "bytes 0-1/5000000" } });
    }
    if (url.hostname === "ccmixter.org" && url.pathname === "/api/query") {
      if (failArchive) return Response.json([]);
      return Response.json(url.searchParams.get("lic") === "by" ? rows : []);
    }
    if (url.hostname === "ccmixter.org" && url.pathname.startsWith("/content/")) {
      if (!headers.get("Referer")?.startsWith("https://ccmixter.org/files/")) return new Response("Referer required", { status: 403 });
      return new Response("ID", { status: 206, headers: { "content-type": "audio/mpeg", "accept-ranges": "bytes", "content-range": "bytes 0-2/200000" } });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };
}

test("/api/search merges the local library and both open sources, deduplicates, and survives a source failure", async t => {
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  const calls = [];
  globalThis.fetch = setupFetch({ calls });
  const env = { DB: createD1(), BOT_TOKEN, MINI_APP_URL: "https://app.test" };
  const initData = await signedInitData({ id: 51, first_name: "A" });
  const response = await worker.fetch(post("/api/search", { initData, query: "ambient" }), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.sources, { library: "ok", ia: "ok", ccmixter: "ok" });
  assert.equal(body.tracks.length, 2, "the same title/artist from IA and ccMixter is shown once");
  assert.deepEqual(body.tracks.map(track => track.source).sort(), ["Internet Archive", "ccMixter"].sort());
  assert.ok(body.tracks.every(track => track.duration >= 45 && track.external && track.licenseUrl && track.quality));
  assert.ok(calls.some(call => call.url.hostname === "archive.org"));
  assert.equal(calls.filter(call => call.url.pathname === "/api/query").length, 3, "all ccMixter license filters run in parallel");

  globalThis.fetch = setupFetch({ failArchive: true });
  const partial = await worker.fetch(post("/api/search", { initData, query: "ambient" }), env);
  assert.equal(partial.status, 200, "source failure does not fail the combined route");
  assert.deepEqual((await partial.json()).sources, { library: "ok", ia: "error", ccmixter: "ok" });
});

test("external audio requires Mini App authentication, signed ticket, source allowlist and preserves Range/Referer", async t => {
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  const calls = [];
  globalThis.fetch = setupFetch({ calls });
  const env = { DB: createD1(), BOT_TOKEN, MINI_APP_URL: "https://app.test" };
  const initData = await signedInitData({ id: 52, first_name: "B" });
  const search = await worker.fetch(post("/api/search", { initData, query: "ambient" }), env);
  const track = (await search.json()).tracks.find(item => item.sourceKey === "ccmixter" && item.title === "Mix");
  assert.ok(track?.sourceProof, "only selected, fully checked catalog tracks receive a source proof");
  const { upstreamUrl, pageUrl } = track;

  const unauthenticated = await worker.fetch(post("/api/external/play", { source: "ccmixter", upstreamUrl, pageUrl, initData: "bad" }), env);
  assert.equal(unauthenticated.status, 401);
  const invalid = await worker.fetch(post("/api/external/play", { source: "ccmixter", upstreamUrl: "https://evil.example/a.mp3", pageUrl, initData }), env);
  assert.equal(invalid.status, 400);
  const arbitraryAllowedHost = await worker.fetch(post("/api/external/play", { source: "ccmixter", upstreamUrl, pageUrl, initData }), env);
  assert.equal(arbitraryAllowedHost.status, 403, "valid host alone is not proof of a licensed search result");

  const issued = await worker.fetch(post("/api/external/play", { source: "ccmixter", upstreamUrl, pageUrl, sourceProof: track.sourceProof, initData }), env);
  assert.equal(issued.status, 200);
  const { streamUrl } = await issued.json();
  const streamed = await worker.fetch(new Request(streamUrl, { headers: { Range: "bytes=0-2", Origin: "https://app.test" } }), env);
  assert.equal(streamed.status, 206);
  assert.equal(streamed.headers.get("content-type"), "audio/mpeg");
  const streamCall = calls.find(call => call.url.toString() === upstreamUrl && call.headers.get("Range") === "bytes=0-2");
  assert.equal(streamCall.headers.get("Range"), "bytes=0-2");
  assert.equal(streamCall.headers.get("Referer"), pageUrl);

  const tampered = new URL(streamUrl);
  tampered.searchParams.set("url", "https://evil.example/steal.mp3");
  const blocked = await worker.fetch(new Request(tampered), env);
  assert.equal(blocked.status, 403);
});
