import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";
import { BOT_TOKEN, signedInitData, post } from "./helpers/telegram.js";
import { createD1 } from "./helpers/d1.js";

const PAGE_URL = "https://commons.wikimedia.org/wiki/File:Open_song.ogg";
const MEDIA_URL = "https://upload.wikimedia.org/wikipedia/commons/a/ab/open_song.ogg";

function commonsPage(pageid, title, url, licenseUrl = "https://creativecommons.org/licenses/by-sa/4.0") {
  return {
    pageid,
    title,
    imageinfo: [{
      url,
      descriptionurl: PAGE_URL,
      size: 3000000,
      duration: 185,
      mime: "audio/ogg",
      mediatype: "AUDIO",
      extmetadata: {
        ObjectName: { value: "Open song" },
        Artist: { value: "Artist" },
        LicenseShortName: { value: "CC BY-SA 4.0" },
        LicenseUrl: { value: licenseUrl },
      },
    }],
  };
}

function setupFetch({ failCommons = false, calls = [] } = {}) {
  return async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url);
    const headers = new Headers(init.headers || {});
    calls.push({ url, init, headers });
    if (url.hostname === "commons.wikimedia.org" && url.pathname === "/w/api.php" && url.searchParams.get("list") === "search") {
      if (failCommons) return Response.json({ error: { code: "cirrussearch-too-busy-error" } });
      return Response.json({ query: { search: [
        { title: "File:Open_song.ogg" },
        { title: "File:Open_song_duplicate.ogg" },
        { title: "File:Noncommercial.ogg" },
      ] } });
    }
    if (url.hostname === "commons.wikimedia.org" && url.pathname === "/w/api.php" && url.searchParams.get("prop") === "imageinfo") {
      return Response.json({ query: { pages: [
        commonsPage(7, "File:Open_song.ogg", MEDIA_URL),
        commonsPage(8, "File:Open_song_duplicate.ogg", "https://upload.wikimedia.org/wikipedia/commons/b/bc/open_song_duplicate.ogg"),
        commonsPage(9, "File:Noncommercial.ogg", "https://upload.wikimedia.org/wikipedia/commons/c/cd/noncommercial.ogg", "https://creativecommons.org/licenses/by-nc/4.0"),
      ] } });
    }
    if (url.hostname === "upload.wikimedia.org") {
      if (headers.get("Range") !== "bytes=0-1" && headers.get("Range") !== "bytes=0-2") return new Response("Range required", { status: 400 });
      if (headers.get("Range") === "bytes=0-2" && headers.get("Referer") !== PAGE_URL) return new Response("Referer required", { status: 403 });
      const end = headers.get("Range") === "bytes=0-1" ? 1 : 2;
      return new Response("ID", { status: 206, headers: { "content-type": "audio/ogg", "accept-ranges": "bytes", "content-range": `bytes 0-${end}/3000000` } });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };
}

test("/api/search returns deduplicated licensed Wikimedia audio and does not query excluded catalogs", async t => {
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  const calls = [];
  globalThis.fetch = setupFetch({ calls });
  const env = { DB: createD1(), BOT_TOKEN, MINI_APP_URL: "https://app.test" };
  const initData = await signedInitData({ id: 51, first_name: "A" });
  const response = await worker.fetch(post("/api/search", { initData, query: "ambient" }), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.sources, { library: "ok", wikimedia: "ok" });
  assert.equal(body.tracks.length, 1, "same title and artist from separate Commons files is shown once");
  const track = body.tracks[0];
  assert.equal(track.source, "Wikimedia Commons");
  assert.equal(track.sourceKey, "wikimedia");
  assert.equal(track.license, "CC BY-SA");
  assert.equal(track.duration, 185);
  assert.ok(track.external && track.licenseUrl && track.quality && track.sourceProof);
  assert.ok(calls.every(call => !["archive.org", "ccmixter.org"].includes(call.url.hostname)));

  globalThis.fetch = setupFetch({ failCommons: true });
  const partial = await worker.fetch(post("/api/search", { initData, query: "ambient" }), env);
  assert.equal(partial.status, 200, "a Commons error does not fail the combined route");
  assert.deepEqual((await partial.json()).sources, { library: "ok", wikimedia: "error" });
});

test("external audio requires Mini App authentication, signed proof, target allowlist and preserves byte ranges", async t => {
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  const calls = [];
  globalThis.fetch = setupFetch({ calls });
  const env = { DB: createD1(), BOT_TOKEN, MINI_APP_URL: "https://app.test" };
  const initData = await signedInitData({ id: 52, first_name: "B" });
  const search = await worker.fetch(post("/api/search", { initData, query: "ambient" }), env);
  const track = (await search.json()).tracks[0];
  assert.ok(track?.sourceProof, "only fully checked catalog tracks receive a source proof");
  const { upstreamUrl, pageUrl } = track;

  const unauthenticated = await worker.fetch(post("/api/external/play", { source: "wikimedia", upstreamUrl, pageUrl, initData: "bad" }), env);
  assert.equal(unauthenticated.status, 401);
  const invalid = await worker.fetch(post("/api/external/play", { source: "wikimedia", upstreamUrl: "https://evil.example/audio.ogg", pageUrl, initData }), env);
  assert.equal(invalid.status, 400);
  const arbitraryAllowedHost = await worker.fetch(post("/api/external/play", { source: "wikimedia", upstreamUrl, pageUrl, initData }), env);
  assert.equal(arbitraryAllowedHost.status, 403, "host allowlisting alone is not proof of a licensed search result");

  const issued = await worker.fetch(post("/api/external/play", { source: "wikimedia", upstreamUrl, pageUrl, sourceProof: track.sourceProof, initData }), env);
  assert.equal(issued.status, 200);
  const { streamUrl } = await issued.json();
  const streamed = await worker.fetch(new Request(streamUrl, { headers: { Range: "bytes=0-2", Origin: "https://app.test" } }), env);
  assert.equal(streamed.status, 206);
  assert.equal(streamed.headers.get("content-type"), "audio/ogg");
  const streamCall = calls.find(call => call.url.toString() === upstreamUrl && call.headers.get("Range") === "bytes=0-2");
  assert.ok(streamCall);
  assert.equal(streamCall.headers.get("Referer"), pageUrl);

  const tampered = new URL(streamUrl);
  tampered.searchParams.set("url", "https://evil.example/steal.ogg");
  const blocked = await worker.fetch(new Request(tampered), env);
  assert.equal(blocked.status, 403);
});
