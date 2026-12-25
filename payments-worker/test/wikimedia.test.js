import test from "node:test";
import assert from "node:assert/strict";
import { searchWikimedia, isWikimediaAudioTarget } from "../wikimedia.js";

const file = (pageid, title, overrides = {}) => ({
  pageid,
  title,
  imageinfo: [{
    url: `https://upload.wikimedia.org/wikipedia/commons/a/ab/${pageid}.ogg?utm_source=commons.wikimedia.org`,
    descriptionurl: `https://commons.wikimedia.org/wiki/File:${pageid}.ogg`,
    size: 3000000,
    duration: 185,
    mime: "audio/ogg",
    mediatype: "AUDIO",
    extmetadata: {
      ObjectName: { value: "Open song" },
      Artist: { value: "<a href=\"https://commons.wikimedia.org/wiki/User:Artist\">Artist</a> &amp; Group" },
      LicenseShortName: { value: "CC BY-SA 4.0" },
      LicenseUrl: { value: "https://creativecommons.org/licenses/by-sa/4.0" },
    },
    ...overrides,
  }],
});

function mockCommons(pages) {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url);
    calls.push({ url, init });
    if (url.hostname === "commons.wikimedia.org" && url.pathname === "/w/api.php" && url.searchParams.get("list") === "search") {
      return Response.json({ query: { search: pages.map(page => ({ title: page.title })) } });
    }
    if (url.hostname === "commons.wikimedia.org" && url.pathname === "/w/api.php" && url.searchParams.get("prop") === "imageinfo") {
      return Response.json({ query: { pages } });
    }
    if (url.hostname === "upload.wikimedia.org") {
      if (init.headers?.Range !== "bytes=0-1") return new Response("Range required", { status: 400 });
      return new Response("ID", { status: 206, headers: { "Content-Type": "audio/ogg", "Content-Range": "bytes 0-1/3000000" } });
    }
    throw new Error(`Unexpected request: ${url}`);
  };
  return { fetchImpl, calls };
}

test("Wikimedia returns only playable full-length audio under reusable licenses and includes attribution metadata", async () => {
  const valid = file(7, "File:Open song.ogg");
  const nonCommercial = file(8, "File:NC song.ogg", {
    extmetadata: { LicenseShortName: { value: "CC BY-NC 4.0" }, LicenseUrl: { value: "https://creativecommons.org/licenses/by-nc/4.0" } },
  });
  const short = file(9, "File:Short.ogg", { duration: 20 });
  const wrongHost = file(10, "File:Bad host.ogg", {
    url: "https://evil.example/audio.ogg",
  });
  const { fetchImpl, calls } = mockCommons([valid, nonCommercial, short, wrongHost]);
  const result = await searchWikimedia("ambient music", fetchImpl);
  assert.equal(result.query, "ambient music");
  assert.equal(result.tracks.length, 1);
  assert.equal(result.tracks[0].title, "Open song");
  assert.equal(result.tracks[0].performer, "Artist & Group");
  assert.equal(result.tracks[0].license, "CC BY-SA");
  assert.equal(result.tracks[0].source, "Wikimedia Commons");
  assert.equal(result.tracks[0].sourceKey, "wikimedia");
  assert.equal(result.tracks[0].duration, 185);
  assert.equal(result.tracks[0].upstreamUrl, "https://upload.wikimedia.org/wikipedia/commons/a/ab/7.ogg");
  assert.ok(result.tracks[0].licenseUrl);
  assert.ok(calls.some(call => call.url.searchParams.get("srsearch") === "filetype:audio ambient music"));
  assert.ok(calls.filter(call => call.url.hostname === "upload.wikimedia.org").every(call => call.init.headers.Range === "bytes=0-1"));
});

test("Wikimedia does not search an empty query and rejects unapproved audio hosts and description pages", async () => {
  let count = 0;
  assert.deepEqual(await searchWikimedia("  ", async () => { count++; throw new Error("must not fetch"); }), { query: "", tracks: [] });
  assert.equal(count, 0);
  assert.equal(isWikimediaAudioTarget("https://evil.example/a.mp3", "https://commons.wikimedia.org/wiki/File:a.mp3"), false);
  assert.equal(isWikimediaAudioTarget("https://upload.wikimedia.org/wikipedia/commons/a/ab/a.mp3", "https://evil.example/wiki/File:a.mp3"), false);
  assert.equal(isWikimediaAudioTarget("https://upload.wikimedia.org/wikipedia/commons/a/ab/a.mp3?download=1", "https://commons.wikimedia.org/wiki/File:a.mp3"), false);
});

test("Wikimedia search rejects API errors instead of silently treating them as valid empty results", async () => {
  const fetchImpl = async () => Response.json({ error: { code: "cirrussearch-too-busy-error" } });
  await assert.rejects(searchWikimedia("song", fetchImpl), /cirrussearch-too-busy-error/);
});

test("Wikimedia rejects audio servers that ignore Range and return a full 200 response", async () => {
  const page = file(11, "File:Range ignored.ogg");
  const fetchImpl = async input => {
    const url = new URL(typeof input === "string" ? input : input.url);
    if (url.hostname === "commons.wikimedia.org" && url.searchParams.get("list") === "search") {
      return Response.json({ query: { search: [{ title: page.title }] } });
    }
    if (url.hostname === "commons.wikimedia.org" && url.searchParams.get("prop") === "imageinfo") {
      return Response.json({ query: { pages: [page] } });
    }
    if (url.hostname === "upload.wikimedia.org") {
      return new Response("whole audio", { status: 200, headers: { "Content-Type": "audio/ogg" } });
    }
    throw new Error(`Unexpected request: ${url}`);
  };
  const result = await searchWikimedia("ambient", fetchImpl);
  assert.equal(result.tracks.length, 0);
});
