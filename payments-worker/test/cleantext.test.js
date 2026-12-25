import test from "node:test";
import assert from "node:assert/strict";
import worker, { cleanTrackText } from "../worker.js";

test("ссылки и @каналы убираются из названия и исполнителя", () => {
  assert.equal(cleanTrackText("T.me/MarsMusic_N1"), "");
  assert.equal(cleanTrackText("Club Udar (Bass) ."), "Club Udar (Bass)");
  assert.equal(cleanTrackText("Darakht . https://t.me/MarsMusic_N1"), "Darakht");
  assert.equal(cleanTrackText("Shahzoda | @MarsMusic_N1"), "Shahzoda");
  assert.equal(cleanTrackText("Ering bo'lay (t.me/MarsMusic_N1)"), "Ering bo'lay");
  assert.equal(cleanTrackText("Ed Sheeran"), "Ed Sheeran");
  assert.equal(cleanTrackText("Yulduzlar — Shahzoda"), "Yulduzlar — Shahzoda");
  assert.equal(cleanTrackText("a@b.com Song"), "a@b.com Song");
});

test("публичный список треков не показывает ссылки, даже если они уже лежат в базе", async () => {
  const { createD1 } = await import("./helpers/d1.js");
  const { BOT_TOKEN, signedInitData, post } = await import("./helpers/telegram.js");
  const db = createD1();
  db.sqlite.prepare("INSERT INTO tracks (file_unique_id, file_id, title, performer, duration, file_size, mime_type, search_text, added_at) VALUES ('u1','f1','Club Udar (Bass) .','T.me/MarsMusic_N1',20,1,'audio/mpeg','t me marsmusic n1 club udar',1)").run();
  const env = { DB: db, BOT_TOKEN, MINI_APP_URL: "https://app.test" };
  const res = await worker.fetch(post("/api/tracks", { initData: await signedInitData({ id: 9 }), ids: [1] }), env);
  const text = JSON.stringify(await res.json());
  assert.ok(text.includes("Club Udar (Bass)"));
  assert.ok(!/t\.me|marsmusic/i.test(text), text);
});
