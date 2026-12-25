import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";
import { BOT_TOKEN, signedInitData, post } from "./helpers/telegram.js";
import { createD1 } from "./helpers/d1.js";

function audiusTrack({ id, title, artist, duration = 180, extra = {} }) {
  return {
    id,
    title,
    duration,
    permalink: `https://audius.co/${artist.toLowerCase()}/${title.toLowerCase().replaceAll(" ", "-")}`,
    is_streamable: true,
    is_stream_gated: false,
    is_download_gated: false,
    is_unlisted: false,
    is_delete: false,
    is_available: true,
    user: { name: artist, handle: artist.toLowerCase() },
    ...extra,
  };
}

function setupFetch({ rows, failAudius = false, redirectTo = "https://creatornode.audius.co/v1/tracks/a1/stream?sig=test", calls = [] }) {
  const tracks = rows ?? [
    audiusTrack({ id: "a1", title: "Song", artist: "Artist" }),
    audiusTrack({ id: "a2", title: "Song", artist: "Artist" }),
    audiusTrack({ id: "a3", title: "Mix", artist: "DJ" }),
  ];
  return async (input, init = {}) => {
    const url = new URL(String(input));
    const headers = new Headers(init.headers || {});
    calls.push({ url, init, headers });

    if (url.hostname === "api.audius.co" && url.pathname === "/v1/tracks/search") {
      if (failAudius) return new Response("down", { status: 503 });
      return Response.json({ data: tracks });
    }
    if (url.hostname === "api.audius.co" && /^\/v1\/tracks\/[A-Za-z0-9_-]+\/stream$/.test(url.pathname)) {
      return new Response(null, { status: 302, headers: { Location: redirectTo } });
    }
    if (url.hostname === "creatornode.audius.co" && url.pathname === "/v1/tracks/a1/stream") {
      return new Response("audio-bytes", { status: 206, headers: {
        "Content-Type": "audio/mpeg",
        "Accept-Ranges": "bytes",
        "Content-Range": "bytes 0-2/5000000",
        "Content-Length": "3",
      } });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };
}

test("/api/search merges the local library with Audius, deduplicates, and isolates Audius failures", async t => {
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  const calls = [];
  globalThis.fetch = setupFetch({ calls });
  const DB = createD1();
  DB.exec("INSERT INTO tracks (file_unique_id, file_id, title, performer, duration, search_text, added_at) VALUES ('local-1', 'file-1', 'Local Catalog Song', 'Library Artist', 190, 'ambient local catalog song library artist', 1)");
  const env = {
    DB, BOT_TOKEN, MINI_APP_URL: "https://app.test",
    AUDIUS_API_BEARER_TOKEN: "test-api-bearer",
  };
  const initData = await signedInitData({ id: 51, first_name: "A" });

  const response = await worker.fetch(post("/api/search", { initData, query: "ambient" }), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.sources, { library: "ok", audius: "ok" });
  assert.equal(body.tracks.length, 3, "duplicate title and artist is shown only once; local tracks remain in the list");
  assert.deepEqual(body.tracks.map(track => track.source).sort(), ["Audius", "Audius", "VKMuzicX"].sort());
  const audiusTracks = body.tracks.filter(track => track.external);
  assert.equal(audiusTracks.length, 2);
  assert.ok(audiusTracks.every(track => track.licenseUrl === "https://audius.org/open-music-license.pdf"));
  assert.ok(audiusTracks.some(track => track.copyrightNotice.includes("© Artist")));
  assert.ok(calls.some(call => call.url.hostname === "api.audius.co" && call.url.pathname === "/v1/tracks/search"));
  assert.equal(calls.some(call => call.url.hostname === "archive.org" || call.url.hostname === "ccmixter.org"), false,
    "Archive and ccMixter are not fallback sources in unified search");

  await worker.fetch(post("/api/search", { initData, query: "ambient" }), env);
  assert.equal(calls.filter(call => call.url.pathname === "/v1/tracks/search").length, 2,
    "Audius search responses are not persistently cached");

  globalThis.fetch = setupFetch({ failAudius: true });
  const partial = await worker.fetch(post("/api/search", { initData, query: "ambient" }), env);
  assert.equal(partial.status, 200, "Audius failure does not fail the combined route");
  const partialBody = await partial.json();
  assert.deepEqual(partialBody.sources, { library: "ok", audius: "error" });
  assert.equal(partialBody.tracks.length, 1, "local results survive when Audius is unavailable");
  assert.equal(partialBody.tracks[0].title, "Local Catalog Song");
});

test("Audius search is read-only and requires no client-side secret in its result", async t => {
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  const calls = [];
  globalThis.fetch = setupFetch({ calls, rows: [audiusTrack({ id: "a1", title: "Song", artist: "Artist" })] });
  const env = { DB: createD1(), BOT_TOKEN, AUDIUS_API_BEARER_TOKEN: "test-api-bearer", AUDIUS_API_KEY: "test-api-key" };
  const initData = await signedInitData({ id: 53, first_name: "C" });
  const response = await worker.fetch(post("/api/search", { initData, query: "song" }), env);
  const body = await response.json();
  const track = body.tracks[0];
  assert.equal(response.status, 200);
  assert.equal(calls[0].headers.get("authorization"), "Bearer test-api-bearer");
  assert.equal(JSON.stringify(body).includes("test-api-key"), false);
  assert.equal(JSON.stringify(body).includes("test-api-bearer"), false);
  assert.equal(track.upstreamUrl, "https://api.audius.co/v1/tracks/a1/stream");
});

test("Audius streaming requires Mini App authentication, signed proof, allowlisted source, and preserves Range safely", async t => {
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  const calls = [];
  globalThis.fetch = setupFetch({ calls });
  const env = {
    DB: createD1(), BOT_TOKEN, MINI_APP_URL: "https://app.test",
    AUDIUS_API_KEY: "test-api-key",
    AUDIUS_API_BEARER_TOKEN: "test-api-bearer",
  };
  const initData = await signedInitData({ id: 52, first_name: "B" });
  const search = await worker.fetch(post("/api/search", { initData, query: "ambient" }), env);
  const track = (await search.json()).tracks.find(item => item.sourceKey === "audius" && item.title === "Song");
  assert.ok(track?.sourceProof, "only validated Audius catalog entries receive a signed proof");
  assert.equal(track.upstreamUrl, "https://api.audius.co/v1/tracks/a1/stream");
  assert.equal(track.upstreamUrl.includes("test-api-key"), false);

  const unauthenticated = await worker.fetch(post("/api/external/play", {
    source: "audius", upstreamUrl: track.upstreamUrl, pageUrl: track.pageUrl, initData: "bad",
  }), env);
  assert.equal(unauthenticated.status, 401);

  const unsafe = await worker.fetch(post("/api/external/play", {
    source: "audius", upstreamUrl: "https://evil.example/v1/tracks/a1/stream", pageUrl: track.pageUrl, initData,
  }), env);
  assert.equal(unsafe.status, 400);

  const noProof = await worker.fetch(post("/api/external/play", {
    source: "audius", upstreamUrl: track.upstreamUrl, pageUrl: track.pageUrl, initData,
  }), env);
  assert.equal(noProof.status, 403, "valid host alone is not proof of a catalog result");

  const issued = await worker.fetch(post("/api/external/play", {
    source: "audius", upstreamUrl: track.upstreamUrl, pageUrl: track.pageUrl,
    sourceProof: track.sourceProof, initData,
  }), env);
  assert.equal(issued.status, 200);
  const { streamUrl } = await issued.json();
  assert.equal(streamUrl.includes("test-api-key"), false);
  const streamed = await worker.fetch(new Request(streamUrl, {
    headers: { Range: "bytes=0-2", Origin: "https://app.test" },
  }), env);
  assert.equal(streamed.status, 206);
  assert.equal(streamed.headers.get("content-type"), "audio/mpeg");
  assert.equal(streamed.headers.get("content-range"), "bytes 0-2/5000000");
  assert.equal(streamed.headers.get("cache-control"), "no-store");
  assert.equal(streamed.headers.get("access-control-allow-origin"), "https://app.test");

  const apiStreamCall = calls.find(call => call.url.hostname === "api.audius.co" && call.url.pathname.endsWith("/stream"));
  assert.equal(apiStreamCall.url.searchParams.get("api_key"), "test-api-key");
  assert.equal(apiStreamCall.url.searchParams.get("preview"), "false");
  assert.equal(apiStreamCall.headers.get("authorization"), "Bearer test-api-bearer");
  assert.equal(apiStreamCall.headers.get("Range"), "bytes=0-2");
  const mediaCall = calls.find(call => call.url.hostname === "creatornode.audius.co");
  assert.ok(mediaCall);
  assert.equal(mediaCall.headers.get("Range"), "bytes=0-2");
  assert.equal(mediaCall.headers.has("Authorization"), false, "the bearer token is not forwarded to the CDN");

  const tampered = new URL(streamUrl);
  tampered.searchParams.set("url", "https://evil.example/v1/tracks/a1/stream");
  const blocked = await worker.fetch(new Request(tampered), env);
  assert.equal(blocked.status, 403);
});

test("Audius stream proxy rejects a redirect outside Audius-controlled host domains", async t => {
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  globalThis.fetch = setupFetch({ redirectTo: "https://evil.example/audio.mp3" });
  const env = { DB: createD1(), BOT_TOKEN, AUDIUS_API_KEY: "test-api-key" };
  const initData = await signedInitData({ id: 54, first_name: "D" });
  const search = await worker.fetch(post("/api/search", { initData, query: "ambient" }), env);
  const track = (await search.json()).tracks[0];
  const issued = await worker.fetch(post("/api/external/play", {
    source: "audius", upstreamUrl: track.upstreamUrl, pageUrl: track.pageUrl,
    sourceProof: track.sourceProof, initData,
  }), env);
  const { streamUrl } = await issued.json();
  const response = await worker.fetch(new Request(streamUrl, { headers: { Range: "bytes=0-1" } }), env);
  assert.equal(response.status, 502);
});
