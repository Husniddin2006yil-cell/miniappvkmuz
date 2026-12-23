import test from "node:test";
import assert from "node:assert/strict";
import { searchCcMixter } from "../ccmixter.js";

const makeUpload = (overrides = {}) => ({
  upload_id: 123,
  upload_name: "Full Song",
  user_real_name: "Artist",
  user_name: "artist",
  file_page_url: "https://ccmixter.org/files/artist/123",
  license_url: "http://creativecommons.org/licenses/by/4.0/",
  files: [{
    file_id: 456,
    file_name: "artist_-_full_song.mp3",
    file_nicname: "mp3",
    download_url: "https://ccmixter.org/content/artist/artist_-_full_song.mp3",
    file_rawsize: 123456,
    file_format_info: { "media-type": "audio", "default-ext": "mp3", ps: "3:05", br: "VBR", sr: "44k", ch: "stereo" },
    file_extra: { type: "original" },
  }],
  ...overrides,
});

function fakeApi(rowsByLicense, calls = []) {
  return async (url, init = {}) => {
    const u = new URL(String(url));
    if (u.hostname === "ccmixter.org" && u.pathname === "/api/query") {
      calls.push({ url: u, init });
      return Response.json(rowsByLicense[u.searchParams.get("lic")] || []);
    }
    if (u.hostname === "ccmixter.org" && u.pathname.startsWith("/content/")) {
      calls.push({ url: u, init });
      if (init.headers?.Referer !== "https://ccmixter.org/files/artist/123") return new Response("Forbidden", { status: 403 });
      if (init.headers?.Range !== "bytes=0-1") return new Response("Range required", { status: 400 });
      return new Response("ID", { status: 206, headers: { "Content-Type": "audio/mpeg", "Content-Range": "bytes 0-1/123456" } });
    }
    throw new Error(`Unexpected request: ${url}`);
  };
}

test("ccMixter returns only full, licensed and byte-range playable MP3 files with quality metadata", async () => {
  const calls = [];
  const upload = makeUpload();
  const { query, tracks } = await searchCcMixter("ambient", fakeApi({ by: [upload] }, calls));
  assert.equal(query, "ambient");
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].title, "Full Song");
  assert.equal(tracks[0].duration, 185);
  assert.equal(tracks[0].license, "CC BY");
  assert.equal(tracks[0].source, "ccMixter");
  assert.equal(tracks[0].quality, "VBR · MP3 · 44 kHz · stereo");
  assert.equal(tracks[0].upstreamUrl, "https://ccmixter.org/content/artist/artist_-_full_song.mp3");
  const mediaCall = calls.find(call => call.url.pathname.startsWith("/content/"));
  assert.equal(mediaCall.init.headers.Referer, "https://ccmixter.org/files/artist/123");
  assert.equal(mediaCall.init.headers.Range, "bytes=0-1");
  assert.deepEqual(calls.filter(call => call.url.pathname === "/api/query").map(call => call.url.searchParams.get("lic")).sort(), ["by", "pd", "sa"]);
});

test("ccMixter rejects non-allowlisted rights, previews, short audio, unsafe URLs and broken media", async () => {
  const valid = makeUpload();
  const by = [
    valid,
    makeUpload({ upload_id: 124, license_url: "http://creativecommons.org/licenses/by-nc/4.0/" }),
    makeUpload({ upload_id: 125, files: [makeUpload().files[0] && { ...makeUpload().files[0], file_id: 457, file_extra: { type: "preview", ccud: "preview" } }] }),
    makeUpload({ upload_id: 126, files: [{ ...makeUpload().files[0], file_id: 458, file_format_info: { ...makeUpload().files[0].file_format_info, ps: "0:30" } }] }),
    makeUpload({ upload_id: 127, files: [{ ...makeUpload().files[0], file_id: 459, download_url: "https://evil.example/audio.mp3" }] }),
    makeUpload({ upload_id: 128, files: [{ ...makeUpload().files[0], file_id: 460, download_url: "https://ccmixter.org/content/artist/gone.mp3" }] }),
  ];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(String(url));
    if (u.pathname === "/api/query") return Response.json(u.searchParams.get("lic") === "by" ? by : []);
    if (u.pathname.endsWith("gone.mp3")) return new Response("no", { status: 403 });
    return new Response("ID", { status: 206, headers: { "content-type": "audio/mpeg" } });
  };
  const { tracks } = await searchCcMixter("ambient", fetchImpl);
  assert.deepEqual(tracks.map(track => track.id), ["ccmixter:123:456"]);
});

test("ccMixter keeps valid results when one license-filter request fails", async () => {
  const fetchImpl = async url => {
    const u = new URL(String(url));
    if (u.pathname === "/api/query") {
      if (u.searchParams.get("lic") === "sa") return new Response("temporary failure", { status: 503 });
      return Response.json(u.searchParams.get("lic") === "by" ? [makeUpload()] : []);
    }
    return new Response("ID", { status: 206, headers: { "content-type": "audio/mpeg" } });
  };
  const result = await searchCcMixter("ambient", fetchImpl);
  assert.equal(result.partial, true);
  assert.deepEqual(result.tracks.map(track => track.id), ["ccmixter:123:456"]);
});

test("ccMixter does not make network requests for an empty or too-short query", async () => {
  let count = 0;
  const result = await searchCcMixter("x", async () => { count++; throw new Error("should not run"); });
  assert.deepEqual(result, { query: "", tracks: [] });
  assert.equal(count, 0);
});
