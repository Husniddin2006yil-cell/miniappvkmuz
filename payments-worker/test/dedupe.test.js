// Один и тот же трек, перезалитый в канал другим файлом, не должен появляться в библиотеке дважды.
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";
import { createD1 } from "./helpers/d1.js";
import { BOT_TOKEN, post, installFakeTelegram, webhookSecret } from "./helpers/telegram.js";
import { installEmptyOpenCatalogs } from "./helpers/open-catalogs.js";

test.beforeEach(t => installEmptyOpenCatalogs(t));

test("перезалитый трек (другой файл, то же название, исполнитель, длительность ±3 с) не дублируется", async t => {
  const db = createD1();
  const env = { DB: db, BOT_TOKEN, MINI_APP_URL: "https://app.test", CHANNEL_ID: "-1001" };
  const tg = installFakeTelegram({ handler: async () => ({}) });
  t.after(() => tg.restore());
  let n = 0;
  const channel = async audio => worker.fetch(post("/telegram/webhook", { update_id: ++n, channel_post: { message_id: n, chat: { id: -1001, type: "channel" }, audio } }, { "X-Telegram-Bot-Api-Secret-Token": await webhookSecret() }), env);
  const count = () => db.sqlite.prepare("SELECT COUNT(*) AS c FROM tracks").get().c;

  await channel({ file_id: "A", file_unique_id: "UA", title: "Дорога", performer: "Ёлка", duration: 200 });
  await channel({ file_id: "B", file_unique_id: "UB", title: "дорога", performer: "ЁЛКА", duration: 202 });
  assert.equal(count(), 1, "то же самое с другим регистром и длительностью +2 с");
  await channel({ file_id: "C", file_unique_id: "UC", title: "Дорога", performer: "Ёлка", duration: 230 });
  assert.equal(count(), 2, "другая длительность — другая версия");
  await channel({ file_id: "D", file_unique_id: "UD", title: "Дорога", performer: "Другой артист", duration: 200 });
  assert.equal(count(), 3, "другой исполнитель — другой трек");
  await channel({ file_id: "E", file_unique_id: "UE", title: "Без артиста", performer: "", duration: 100 });
  await channel({ file_id: "F", file_unique_id: "UF", title: "Без артиста", performer: "", duration: 100 });
  assert.equal(count(), 5, "без исполнителя не склеиваем (риск ошибиться)");
});
