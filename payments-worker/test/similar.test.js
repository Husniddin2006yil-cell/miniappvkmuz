// «Похожие» для Волны: по тегам и исполнителю последних треков; скрытые и сами эти треки не возвращаются.
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";
import { createD1 } from "./helpers/d1.js";
import { BOT_TOKEN, signedInitData, post } from "./helpers/telegram.js";
import { installEmptyOpenCatalogs } from "./helpers/open-catalogs.js";

test.beforeEach(t => installEmptyOpenCatalogs(t));

test("similar: теги и исполнитель, без исходных и скрытых", async () => {
  const db = createD1();
  const add = db.sqlite.prepare("INSERT INTO tracks (file_unique_id, file_id, title, performer, duration, file_size, mime_type, search_text, added_at, hidden) VALUES (?, ?, ?, ?, 100, 10, 'audio/mpeg', ?, 1, ?)");
  add.run("a", "A", "Phonk One", "Artist X", "phonk one", 0);       // 1 — исходный
  add.run("b", "B", "Phonk Two", "Artist Y", "phonk two", 0);       // 2 — тот же тег
  add.run("c", "C", "Other Song", "Artist X", "other song", 0);     // 3 — тот же исполнитель
  add.run("d", "D", "Jazz", "Artist Z", "jazz", 0);                 // 4 — чужой тег
  add.run("e", "E", "Hidden Phonk", "Artist Q", "hidden phonk", 1); // 5 — скрыт
  db.sqlite.prepare("INSERT INTO track_tags (track_id, tag) VALUES (1,'hiphop'),(2,'hiphop'),(4,'jazz'),(5,'hiphop')").run();
  const env = { DB: db, BOT_TOKEN, MINI_APP_URL: "https://app.test" };
  const res = await worker.fetch(post("/api/discover", { initData: await signedInitData({ id: 7, first_name: "U" }), section: "similar", trackIds: [1] }), env);
  const titles = (await res.json()).tracks.map(x => x.title).sort();
  assert.deepEqual(titles, ["Other Song", "Phonk Two"]);
});

test("artist: все треки исполнителя без учёта регистра, без скрытых", async () => {
  const db = createD1();
  const add = db.sqlite.prepare("INSERT INTO tracks (file_unique_id, file_id, title, performer, duration, file_size, mime_type, search_text, added_at, hidden) VALUES (?, ?, ?, ?, 100, 10, 'audio/mpeg', ?, 1, ?)");
  add.run("a", "A", "One", "Artist X", "one", 0);
  add.run("b", "B", "Two", "ARTIST X", "two", 0);
  add.run("c", "C", "Three", "Artist X", "three", 1);
  add.run("d", "D", "Four", "Artist Y", "four", 0);
  const env = { DB: db, BOT_TOKEN, MINI_APP_URL: "https://app.test" };
  const res = await worker.fetch(post("/api/discover", { initData: await signedInitData({ id: 7, first_name: "U" }), section: "artist", name: "artist x" }), env);
  assert.deepEqual((await res.json()).tracks.map(x => x.title).sort(), ["One", "Two"]);
});
