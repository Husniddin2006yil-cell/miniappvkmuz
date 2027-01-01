// Миграция 0004 только добавляет таблицы и совпадает со schema.sql; цепочка 0001→0004 безопасна для данных Stars.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createD1 } from "./helpers/d1.js";

const read = p => readFileSync(new URL(p, import.meta.url), "utf8");
const m1 = read("../migrations/0001_existing_stars.sql");
const m2 = read("../migrations/0002_music_platform.sql");
const m3 = read("../migrations/0003_music_v2_compat.sql");
const m4 = read("../migrations/0004_growth.sql");
const m5 = read("../migrations/0005_discover.sql");
const m6 = read("../migrations/0006_admin_tools.sql");
const m7 = read("../migrations/0007_cover_lookup.sql");
const m8 = read("../migrations/0008_stats_family.sql");
const m9 = read("../migrations/0009_gifts.sql");
const m10 = read("../migrations/0010_recap.sql");
const m11 = read("../migrations/0011_engage.sql");
const schema = read("../schema.sql");

test("0005 только добавляет таблицу", () => {
  assert.doesNotMatch(m5, /\b(DROP|DELETE|ALTER|UPDATE|RENAME)\b/i);
});

test("0004 не содержит разрушающих команд", () => {
  assert.doesNotMatch(m4, /\b(DROP|DELETE|ALTER|UPDATE|RENAME)\b/i);
  for (const line of m4.split("\n").filter(l => /^CREATE /i.test(l))) assert.match(line, /IF NOT EXISTS/);
});

test("цепочка 0001→0004 даёт те же таблицы, что schema.sql, и данные Stars сохраняются", () => {
  const chain = createD1({ schema: false });
  chain.sqlite.exec(m1);
  chain.sqlite.exec(m2);
  chain.sqlite.prepare("INSERT INTO orders (order_id,tg_user_id,plan,amount,currency,status,invoice_url,created_at,updated_at) VALUES ('o1','42','premium',299,'XTR','paid','u',1,2)").run();
  chain.sqlite.exec(m3);
  const before = chain.sqlite.prepare("SELECT * FROM orders").all();
  chain.sqlite.exec(m4);
  chain.sqlite.exec(m4); // повторное применение безопасно
  chain.sqlite.exec(m5);
  chain.sqlite.exec(m5);
  chain.sqlite.exec(m6);
  chain.sqlite.exec(m7);
  chain.sqlite.exec(m7);
  chain.sqlite.exec(m8);
  chain.sqlite.exec(m8);
  chain.sqlite.exec(m9);
  chain.sqlite.exec(m9);
  chain.sqlite.exec(m10);
  chain.sqlite.exec(m11);
  chain.sqlite.exec(m11);
  chain.sqlite.exec(m10);
  chain.sqlite.exec(m11);
  chain.sqlite.exec(m11);
  assert.deepEqual(chain.sqlite.prepare("SELECT * FROM orders").all(), before);

  const fresh = createD1({ schema: false });
  fresh.sqlite.exec(schema);
  const names = db => db.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name").all().map(r => r.name);
  const fromChain = names(chain).filter(n => !n.startsWith("legacy_") && n !== "d1_migrations");
  const fromSchema = names(fresh);
  for (const table of fromSchema) assert.ok(fromChain.includes(table), `в цепочке нет таблицы ${table}`);
  for (const table of ["app_users", "listen_events", "bonus_premium", "premium_grants", "referrals", "ad_views", "ads", "pack_orders", "pack_payments", "track_tags"]) {
    assert.ok(fromChain.includes(table));
  }
});
