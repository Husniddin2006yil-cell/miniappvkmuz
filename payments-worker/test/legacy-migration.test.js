import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createD1 } from "./helpers/d1.js";
import worker from "../worker.js";
import { BOT_TOKEN, post, signedInitData } from "./helpers/telegram.js";
import { installEmptyOpenCatalogs } from "./helpers/open-catalogs.js";

test.beforeEach(t => installEmptyOpenCatalogs(t));

const read = relative => readFileSync(new URL(relative, import.meta.url), "utf8");
const starsSchema = read("../migrations/0001_existing_stars.sql");
const legacyMusicSchema = read("../migrations/0002_music_platform.sql");
const migration = read("../migrations/0003_music_v2_compat.sql");
const adminTools = read("../migrations/0006_admin_tools.sql");
const coverLookup = read("../migrations/0007_cover_lookup.sql");
const statsFamily = read("../migrations/0008_stats_family.sql");
const giftsMig = read("../migrations/0009_gifts.sql");
const recapMig = read("../migrations/0010_recap.sql");
const engageMig = read("../migrations/0011_engage.sql");
const currentSchema = read("../schema.sql");

function rows(db, table, orderBy) {
  return db.sqlite.prepare(`SELECT * FROM ${table} ORDER BY ${orderBy}`).all();
}

test("actual repository 0002 schema upgrades without losing Stars or music data", async () => {
  const db = createD1({ schema: false });
  db.sqlite.exec(starsSchema);
  db.sqlite.exec(legacyMusicSchema);
  const sql = db.sqlite;

  sql.prepare("INSERT INTO orders (order_id,tg_user_id,plan,amount,currency,status,invoice_url,created_at,updated_at) VALUES ('ord1','42','premium',299,'XTR','paid','https://t.me/$x',1,2)").run();
  sql.prepare("INSERT INTO payments (charge_id,order_id,tg_user_id,plan,amount,currency,paid_at,subscription_expires_at,update_id) VALUES ('charge1','ord1','42','premium',299,'XTR',2,9999999999,8)").run();
  sql.prepare("INSERT INTO subscriptions (tg_user_id,plan,status,expires_at,auto_renew,subscription_charge_id,last_charge_id,updated_at) VALUES ('42','premium','active',9999999999,1,'charge1','charge1',2)").run();
  sql.prepare("INSERT INTO webhook_updates VALUES (8,2)").run();
  sql.prepare("INSERT INTO users VALUES ('42','user','Name',1,2)").run();
  sql.prepare("INSERT INTO tracks (id,title,artist,album,duration,file_id,file_unique_id,channel_message_id,file_size,mime_type,media_kind,search_norm,uploader_id,rights_confirmed,status,created_at,approved_at,play_count) VALUES ('approved-1','Title','Artist','Album',40,'F1','U1',55,900,'audio/mpeg','audio','artist title album','42',1,'approved',100,110,3)").run();
  sql.prepare("INSERT INTO tracks (id,title,artist,album,duration,file_id,file_unique_id,uploader_id,rights_confirmed,status,created_at) VALUES ('pending-1','Pending','','',20,'F2','U2','42',0,'pending',120)").run();
  sql.prepare("INSERT INTO favorites VALUES ('42','approved-1',130)").run();
  sql.prepare("INSERT INTO playlists VALUES ('playlist-1','42','Saved',140)").run();
  sql.prepare("INSERT INTO playlist_tracks VALUES ('playlist-1','approved-1',0,150)").run();
  sql.prepare("INSERT INTO search_requests VALUES ('request-1','42','Artist title','open',160)").run();
  sql.prepare("INSERT INTO play_events (user_id,track_id,played_at) VALUES ('42','approved-1',172800)").run();

  const before = Object.fromEntries([
    ["orders", "order_id"], ["payments", "charge_id"], ["subscriptions", "tg_user_id"], ["webhook_updates", "update_id"],
  ].map(([table, key]) => [table, rows(db, table, key)]));

  sql.exec(migration);
  sql.exec(adminTools);
  sql.exec(coverLookup);
  sql.exec(statsFamily);
  sql.exec(giftsMig);
  sql.exec(recapMig);
  sql.exec(engageMig);
  sql.exec(currentSchema); // Applying the idempotent base schema afterward must remain safe.

  for (const [table, key] of [["orders", "order_id"], ["payments", "charge_id"], ["subscriptions", "tg_user_id"], ["webhook_updates", "update_id"]]) {
    assert.deepEqual(rows(db, table, key), before[table], `${table} is unchanged`);
  }
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM tracks").get().n, 1, "only the approved old track enters the new public catalog");
  assert.equal(sql.prepare("SELECT title, performer, search_text FROM tracks").get().performer, "Artist");
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM legacy_tracks_v1").get().n, 2, "approved and pending source rows remain archived");
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM favorites").get().n, 1);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM playlists").get().n, 1);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM playlist_tracks").get().n, 1);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM music_requests WHERE status = 'open'").get().n, 1);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM play_log WHERE tg_user_id = '42' AND day = 2").get().n, 1);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM legacy_favorites_v1").get().n, 1);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM legacy_playlist_tracks_v1").get().n, 1);
  assert.deepEqual(sql.prepare("PRAGMA foreign_key_check").all(), []);

  const env = { DB: db, BOT_TOKEN, MINI_APP_URL: "https://app.test" };
  const initData = await signedInitData({ id: 42 });
  const call = async (path, body) => {
    const response = await worker.fetch(post(path, { initData, ...body }), env);
    return { status: response.status, body: await response.json() };
  };
  const search = await call("/api/search", { query: "artist title" });
  assert.equal(search.status, 200);
  assert.equal(search.body.tracks[0].title, "Title");
  assert.equal(search.body.tracks[0].performer, "Artist");
  const favoriteList = await call("/api/favorites", { action: "list" });
  assert.equal(favoriteList.status, 200);
  assert.deepEqual(favoriteList.body.ids, [1]);
  const playlistList = await call("/api/playlists", { action: "list" });
  assert.equal(playlistList.status, 200);
  assert.deepEqual(playlistList.body.playlists, [{ id: 1, name: "Saved", count: 1 }]);
});
