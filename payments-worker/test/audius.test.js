import test from "node:test";
import assert from "node:assert/strict";
import { AudiusError, fetchAudiusStream, isAudiusPageUrl, isAudiusStreamUrl, isSafeAudiusRedirect, searchAudius } from "../audius.js";

const AUDIO_MEDIA_HOST = "validator.eeba4a6ca56a0d87af802270217c2a51.r2.cloudflarestorage.com";

function track(overrides = {}) {
  return {
    id: "track_1",
    title: "Full song",
    duration: 185,
    permalink: "https://audius.co/artist/full-song",
    is_streamable: true,
    is_stream_gated: false,
    is_unlisted: false,
    is_delete: false,
    user: { name: "Artist", handle: "artist" },
    ...overrides,
  };
}

test("Audius search uses the read-only API Bearer, normalizes full tracks and excludes restricted/preview entries", async () => {
  const calls = [];
  const responseRows = [
    track(),
    track({ id: "track_1" }),
    track({ id: "short", duration: 30 }),
    track({ id: "gated", is_stream_gated: true }),
    track({ id: "unlisted", is_unlisted: true }),
    track({ id: "nc", license: "CC BY-NC 4.0" }),
    track({ id: "bad-link", permalink: "https://evil.example/artist/song" }),
    track({ id: "not-streamable", is_streamable: false }),
  ];
  const fetchImpl = async (input, init) => {
    const url = new URL(String(input));
    calls.push({ url, headers: new Headers(init.headers) });
    return Response.json({ data: responseRows });
  };

  const result = await searchAudius("  ambient   night  ", { AUDIUS_API_BEARER_TOKEN: "test-bearer" }, fetchImpl);
  assert.equal(result.query, "ambient night");
  assert.equal(result.tracks.length, 1);
  assert.equal(result.tracks[0].id, "audius:track_1");
  assert.equal(result.tracks[0].performer, "Artist");
  assert.equal(result.tracks[0].duration, 185);
  assert.equal(result.tracks[0].source, "Audius");
  assert.equal(result.tracks[0].quality, "MP3");
  assert.equal(result.tracks[0].license, "Audius Open Music License");
  assert.equal(result.tracks[0].licenseUrl, "https://audius.org/open-music-license.pdf");
  assert.match(result.tracks[0].copyrightNotice, /© Artist/);
  assert.equal(result.tracks[0].pageUrl, "https://audius.co/artist/full-song");
  assert.equal(result.tracks[0].upstreamUrl, "https://api.audius.co/v1/tracks/track_1/stream");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.pathname, "/v1/tracks/search");
  assert.equal(calls[0].url.searchParams.get("query"), "ambient night");
  assert.equal(calls[0].url.searchParams.get("limit"), "20");
  assert.equal(calls[0].headers.get("authorization"), "Bearer test-bearer");
  assert.equal(calls[0].url.searchParams.has("api_key"), false);
});

test("Audius search normalizes API-relative permalinks to the official HTTPS site", async () => {
  const result = await searchAudius("ambient", {}, async () => Response.json({
    data: [track({ permalink: "/artist/current-song" })],
  }));
  assert.equal(result.tracks.length, 1);
  assert.equal(result.tracks[0].pageUrl, "https://audius.co/artist/current-song");
});

test("empty and too-short Audius queries do not call the network; optional auth is not fabricated", async () => {
  let calls = 0;
  const noNetwork = async () => { calls++; throw new Error("unexpected network request"); };
  assert.deepEqual(await searchAudius(" x ", {}, noNetwork), { query: "", tracks: [], skipped: true });
  assert.equal(calls, 0);

  const result = await searchAudius("ok", {}, async (_url, init) => {
    calls++;
    assert.equal(new Headers(init.headers).has("authorization"), false);
    return Response.json({ data: [] });
  });
  assert.deepEqual(result.tracks, []);
  assert.equal(calls, 1);
});

test("Audius upstream failures are surfaced as source-specific errors", async () => {
  await assert.rejects(
    searchAudius("ambient", {}, async () => new Response("down", { status: 503 })),
    error => error instanceof AudiusError && error.status === 503 && error.code === "audius_unavailable",
  );
});

test("Audius source URLs are strictly allowlisted", () => {
  assert.equal(isAudiusPageUrl("https://audius.co/artist/song"), true);
  assert.equal(isAudiusPageUrl("/artist/song"), false, "relative API metadata is normalized only by the adapter");
  assert.equal(isAudiusPageUrl("https://evil.example/artist/song"), false);
  assert.equal(isAudiusPageUrl("https://audius.co/artist/song?next=https://evil.example"), false);
  assert.equal(isAudiusStreamUrl("https://api.audius.co/v1/tracks/track_1/stream"), true);
  assert.equal(isAudiusStreamUrl("https://api.audius.co/v1/tracks/track_1/stream?api_key=secret"), false);
  assert.equal(isAudiusStreamUrl("https://evil.example/v1/tracks/track_1/stream"), false);
  assert.equal(isSafeAudiusRedirect("https://creatornode.audius.co/v1/tracks/track_1/stream"), true);
  assert.equal(isSafeAudiusRedirect("https://audius-content-1.cultur3.network/audio"), true);
  assert.equal(isSafeAudiusRedirect(`https://${AUDIO_MEDIA_HOST}/audio?sig=temporary`), true);
  assert.equal(isSafeAudiusRedirect("https://validator.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.r2.cloudflarestorage.com/audio"), false);
  assert.equal(isSafeAudiusRedirect("http://creatornode.audius.co/audio"), false);
  assert.equal(isSafeAudiusRedirect("https://evil.example/audio"), false);
});

test("Audius stream sends credentials only to the API host, forwards Range through creator node and verified R2 media, and requests full audio", async () => {
  const calls = [];
  const fetchImpl = async (input, init) => {
    const url = new URL(String(input));
    const headers = new Headers(init.headers);
    calls.push({ url, headers, redirect: init.redirect, method: init.method });
    if (url.hostname === "api.audius.co") {
      return new Response(null, { status: 302, headers: { Location: "https://creatornode.audius.co/v1/tracks/track_1/stream?sig=temporary" } });
    }
    if (url.hostname === "creatornode.audius.co") {
      return new Response(null, { status: 307, headers: { Location: `https://${AUDIO_MEDIA_HOST}/audio?signature=temporary` } });
    }
    return new Response("audio-bytes", { status: 206, headers: { "Content-Type": "audio/mpeg", "Accept-Ranges": "bytes", "Content-Range": "bytes 0-10/5000000" } });
  };

  const response = await fetchAudiusStream({
    upstreamUrl: "https://api.audius.co/v1/tracks/track_1/stream",
    range: "bytes=0-10",
    apiKey: "test-api-key",
    bearerToken: "test-api-bearer",
  }, fetchImpl);

  assert.equal(response.status, 206);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].url.searchParams.get("preview"), "false");
  assert.equal(calls[0].url.searchParams.get("api_key"), "test-api-key");
  assert.equal(calls[0].headers.get("authorization"), "Bearer test-api-bearer");
  assert.equal(calls[0].headers.get("range"), "bytes=0-10");
  assert.equal(calls[0].redirect, "manual");
  assert.equal(calls[1].url.hostname, "creatornode.audius.co");
  assert.equal(calls[1].url.searchParams.get("sig"), "temporary");
  assert.equal(calls[1].url.searchParams.has("api_key"), false);
  assert.equal(calls[1].headers.has("authorization"), false, "Bearer must not leak to a media node");
  assert.equal(calls[1].headers.get("range"), "bytes=0-10");
  assert.equal(calls[2].url.hostname, AUDIO_MEDIA_HOST);
  assert.equal(calls[2].url.searchParams.has("api_key"), false);
  assert.equal(calls[2].headers.has("authorization"), false, "Bearer must not leak to object storage");
  assert.equal(calls[2].headers.get("range"), "bytes=0-10");
});

test("Audius stream rejects unsafe redirects and does not follow them", async () => {
  let calls = 0;
  await assert.rejects(fetchAudiusStream({
    upstreamUrl: "https://api.audius.co/v1/tracks/track_1/stream",
    apiKey: "test-api-key",
  }, async () => {
    calls++;
    return new Response(null, { status: 302, headers: { Location: "https://evil.example/steal" } });
  }), error => error instanceof AudiusError && error.status === 502);
  assert.equal(calls, 1);
});
