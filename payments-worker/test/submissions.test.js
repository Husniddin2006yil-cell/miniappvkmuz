// Заявки на треки от пользователей: бот → администратор (одобрить/отклонить) → канал → каталог.
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";
import { BOT_TOKEN, signedInitData, webhookSecret, post, installFakeTelegram } from "./helpers/telegram.js";
import { installEmptyOpenCatalogs } from "./helpers/open-catalogs.js";

let createD1 = null;
try { ({ createD1 } = await import("./helpers/d1.js")); } catch { console.warn("node:sqlite недоступен — тесты пропущены"); }
const it = createD1 ? test : test.skip;

const ADMIN = 999;
const USER = { id: 501, first_name: "Aziz", username: "aziz", language_code: "uz" };
let counter = 5000;

function setup(t, extraEnv = {}, { failChannel = false } = {}) {
  const db = createD1();
  const env = { DB: db, BOT_TOKEN, MINI_APP_URL: "https://app.test", CHANNEL_ID: "-1001", ADMIN_IDS: String(ADMIN), ...extraEnv };
  const state = { failChannel };
  const tg = installFakeTelegram({
    files: new Map(),
    handler: async (method, payload) => {
      if (method === "sendAudio" && String(payload.chat_id) === "-1001") {
        if (state.failChannel) throw new Error("channel down");
        return { message_id: 77, chat: { id: -1001, type: "channel" }, audio: { file_id: `CH_${payload.audio}`, file_unique_id: state.unique || "UNIQ1", title: "Believer", performer: "Imagine Dragons", duration: 204 } };
      }
      return {};
    },
  });
  t.after(() => tg.restore());
  installEmptyOpenCatalogs(t);
  return { db, env, tg, state };
}

async function webhook(env, update) {
  const response = await worker.fetch(post("/telegram/webhook", { update_id: ++counter, ...update }, { "X-Telegram-Bot-Api-Secret-Token": await webhookSecret() }), env);
  assert.equal(response.status, 200);
}

const audio = (over = {}) => ({ file_id: "FID1", file_unique_id: "UNIQ1", title: "Believer", performer: "Imagine Dragons", duration: 204, file_size: 5_000_000, mime_type: "audio/mpeg", ...over });
const userSends = (env, a = audio(), from = USER) => webhook(env, { message: { message_id: 1, from, chat: { id: from.id, type: "private" }, audio: a } });
const press = (env, data, from = { id: ADMIN, first_name: "Boss" }) => webhook(env, {
  callback_query: { id: `cb${++counter}`, from, data, message: { message_id: 40, chat: { id: from.id, type: "private" } } },
});
const calls = (tg, method) => tg.calls.filter(call => call.method === method).map(call => call.payload);
const subRow = db => db.sqlite.prepare("SELECT * FROM audio_submissions ORDER BY id DESC LIMIT 1").get();

it("пользователь присылает аудио → заявка pending, админ получает трек с кнопками, пользователь — ответ на своём языке", async t => {
  const { db, env, tg } = setup(t);
  await userSends(env);
  const row = subRow(db);
  assert.equal(row.status, "pending");
  assert.equal(row.tg_user_id, "501");
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM tracks").get().n, 0, "в каталог до одобрения не попадает");

  const [toAdmin] = calls(tg, "sendAudio");
  assert.equal(toAdmin.chat_id, ADMIN);
  assert.equal(toAdmin.audio, "FID1");
  assert.match(toAdmin.caption, /Imagine Dragons — Believer/);
  assert.match(toAdmin.caption, /@aziz/);
  const buttons = toAdmin.reply_markup.inline_keyboard[0];
  assert.deepEqual(buttons.map(button => button.callback_data), [`sa:${row.id}`, `sr:${row.id}`]);
  assert.equal(calls(tg, "sendAudio").some(payload => payload.chat_id === "-1001"), false, "в канал пока ничего не ушло");

  const [toUser] = calls(tg, "sendMessage");
  assert.equal(toUser.chat_id, USER.id);
  assert.match(toUser.text, /administratorga/i);
});

it("админ одобряет → трек в канале и в каталоге, пользователь уведомлён, кнопки убраны, повторное нажатие не публикует дважды", async t => {
  const { db, env, tg } = setup(t);
  await userSends(env);
  const id = subRow(db).id;
  await press(env, `sa:${id}`);

  const toChannel = calls(tg, "sendAudio").filter(payload => payload.chat_id === "-1001");
  assert.equal(toChannel.length, 1);
  assert.equal(toChannel[0].audio, "FID1");
  const row = subRow(db);
  assert.equal(row.status, "approved");
  assert.equal(row.decided_by, String(ADMIN));
  const track = db.sqlite.prepare("SELECT * FROM tracks").get();
  assert.equal(track.title, "Believer");
  assert.equal(track.channel_id, "-1001");
  assert.equal(row.track_id, track.id);

  const notice = calls(tg, "sendMessage").find(payload => payload.chat_id === USER.id && /tasdiqlandi/.test(payload.text));
  assert.ok(notice, "пользователь получил уведомление на узбекском");
  assert.ok(notice.reply_markup.inline_keyboard[0][0].web_app);
  assert.deepEqual(calls(tg, "editMessageCaption")[0].reply_markup, { inline_keyboard: [] });

  await press(env, `sa:${id}`);
  assert.equal(calls(tg, "sendAudio").filter(payload => payload.chat_id === "-1001").length, 1, "второе нажатие ничего не публикует");
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM tracks").get().n, 1);
  assert.equal(calls(tg, "answerCallbackQuery").at(-1).show_alert, true);
});

it("одобренный трек находится через /api/search и закрывает открытый запрос пользователя", async t => {
  const { db, env, tg } = setup(t);
  db.sqlite.prepare("INSERT INTO music_requests (tg_user_id, query, norm_query, status, created_at) VALUES ('777', 'believer', 'believer', 'open', 1)").run();
  await userSends(env);
  await press(env, `sa:${subRow(db).id}`);
  const response = await worker.fetch(post("/api/search", { initData: await signedInitData({ id: 777 }), query: "imagine" }), env);
  assert.equal((await response.json()).tracks.length, 1);
  assert.equal(db.sqlite.prepare("SELECT status FROM music_requests").get().status, "done");
  assert.ok(calls(tg, "sendMessage").some(payload => payload.chat_id === 777));
});

it("админ отклоняет → в канал ничего не уходит, пользователь получает отказ", async t => {
  const { db, env, tg } = setup(t);
  await userSends(env);
  await press(env, `sr:${subRow(db).id}`);
  assert.equal(subRow(db).status, "rejected");
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM tracks").get().n, 0);
  assert.equal(calls(tg, "sendAudio").filter(payload => payload.chat_id === "-1001").length, 0);
  assert.ok(calls(tg, "sendMessage").some(payload => payload.chat_id === USER.id && /o'tmadi/.test(payload.text)));
});

it("кнопки работают только у администраторов", async t => {
  const { db, env, tg } = setup(t);
  await userSends(env);
  await press(env, `sa:${subRow(db).id}`, { id: USER.id, first_name: "Aziz" });
  assert.equal(subRow(db).status, "pending");
  assert.equal(calls(tg, "sendAudio").filter(payload => payload.chat_id === "-1001").length, 0);
  await press(env, "garbage", { id: ADMIN, first_name: "Boss" }); // мусорные данные не ломают webhook
  await press(env, "sa:99999");
});

it("ошибка публикации в канал возвращает заявку в pending, её можно одобрить повторно", async t => {
  const { db, env, tg, state } = setup(t, {}, { failChannel: true });
  await userSends(env);
  const id = subRow(db).id;
  await press(env, `sa:${id}`);
  assert.equal(subRow(db).status, "pending");
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM tracks").get().n, 0);
  assert.equal(calls(tg, "answerCallbackQuery").at(-1).show_alert, true);
  assert.equal(calls(tg, "sendMessage").some(payload => /tasdiqlandi/.test(payload.text || "")), false, "пользователю не сообщили об одобрении");
  state.failChannel = false;
  await press(env, `sa:${id}`);
  assert.equal(subRow(db).status, "approved");
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM tracks").get().n, 1);
});

it("дубликаты: уже в каталоге, уже на проверке, слишком большой файл, документ вместо аудио", async t => {
  const { db, env, tg } = setup(t);
  db.sqlite.prepare("INSERT INTO tracks (file_unique_id, file_id, title, performer, duration, search_text, added_at) VALUES ('IN_LIB', 'X', 'Old', '', 1, 'old', 1)").run();
  const texts = () => calls(tg, "sendMessage").map(payload => payload.text);

  await userSends(env, audio({ file_unique_id: "IN_LIB" }));
  assert.match(texts().at(-1), /allaqachon/);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM audio_submissions").get().n, 0);

  await userSends(env, audio({ file_unique_id: "BIG", file_size: 25 * 1024 * 1024 }));
  assert.match(texts().at(-1), /20 MB/);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM audio_submissions").get().n, 0);

  await userSends(env);
  await userSends(env);
  assert.match(texts().at(-1), /kutmoqda/);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM audio_submissions").get().n, 1);

  await webhook(env, { message: { message_id: 2, from: USER, chat: { id: USER.id, type: "private" }, document: { file_id: "D", file_unique_id: "DU", mime_type: "audio/mpeg" } } });
  assert.match(texts().at(-1), /hujjat/);
});

it("лимит: не больше 5 заявок в сутки от одного пользователя", async t => {
  const { db, env, tg } = setup(t);
  for (let i = 1; i <= 6; i++) await userSends(env, audio({ file_unique_id: `U${i}`, file_id: `F${i}` }));
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM audio_submissions").get().n, 5);
  assert.match(calls(tg, "sendMessage").at(-1).text, /5/);
});

it("если канал или админы не настроены — заявка не создаётся, пользователь получает понятный ответ", async t => {
  for (const extra of [{ CHANNEL_ID: "" }, { ADMIN_IDS: "" }]) {
    const { db, env, tg } = setup(t, extra);
    await userSends(env);
    assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM audio_submissions").get().n, 0);
    assert.match(calls(tg, "sendMessage").at(-1).text, /sozlanmagan/);
  }
});

it("если ни один админ не получил заявку (бот заблокирован), заявка удаляется, а не висит вечно", async t => {
  const db = createD1();
  const env = { DB: db, BOT_TOKEN, CHANNEL_ID: "-1001", ADMIN_IDS: String(ADMIN) };
  const tg = installFakeTelegram({ handler: async method => { if (method === "sendAudio") throw new Error("Forbidden: bot was blocked"); return {}; } });
  t.after(() => tg.restore());
  await userSends(env);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM audio_submissions").get().n, 0);
  assert.match(calls(tg, "sendMessage").at(-1).text, /sozlanmagan/);
});

it("аудио самого администратора по-прежнему публикуется сразу, без заявки", async t => {
  const { db, env, tg } = setup(t);
  await webhook(env, { message: { message_id: 3, from: { id: ADMIN, first_name: "Boss" }, chat: { id: ADMIN, type: "private" }, audio: audio() } });
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM audio_submissions").get().n, 0);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM tracks").get().n, 1);
  assert.equal(calls(tg, "sendAudio").filter(payload => payload.chat_id === "-1001").length, 1);
});

it("аудио в группах и каналах не создаёт заявок", async t => {
  const { db, env } = setup(t);
  await webhook(env, { message: { message_id: 4, from: USER, chat: { id: -500, type: "group" }, audio: audio() } });
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM audio_submissions").get().n, 0);
});

it("гонка: другой админ успел одобрить между проверкой и записью → второй ничего не публикует", async t => {
  const { db, env, tg } = setup(t);
  await userSends(env);
  const id = subRow(db).id;
  // Имитируем второй экземпляр Worker: сразу после чтения заявки её «одобряет» кто-то другой.
  const realPrepare = db.prepare;
  db.prepare = sql => {
    const statement = realPrepare(sql);
    if (!sql.startsWith("SELECT id, tg_user_id, file_id")) return statement;
    const realFirst = statement.first.bind(statement);
    statement.first = async () => {
      const row = await realFirst();
      db.sqlite.prepare("UPDATE audio_submissions SET status = 'approved', decided_by = '998' WHERE id = ?").run(id);
      return row;
    };
    return statement;
  };
  await press(env, `sa:${id}`);
  assert.equal(calls(tg, "sendAudio").filter(payload => payload.chat_id === "-1001").length, 0, "проигравший в гонке ничего не публикует");
  assert.equal(calls(tg, "answerCallbackQuery").at(-1).show_alert, true);
});

it("админ шлёт аудио с подписью #pop #love → сразу в канал и каталог, теги сохранены, подпись ушла в канал", async t => {
  const { db, env, tg } = setup(t);
  await webhook(env, { message: { message_id: 9, from: { id: ADMIN, first_name: "Boss" }, chat: { id: ADMIN, type: "private" }, audio: audio(), caption: "#pop #love" } });
  const toChannel = calls(tg, "sendAudio").filter(payload => payload.chat_id === "-1001");
  assert.equal(toChannel.length, 1);
  assert.equal(toChannel[0].caption, "#pop #love");
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM tracks").get().n, 1);
  const tags = db.sqlite.prepare("SELECT tag FROM track_tags ORDER BY tag").all().map(r => r.tag);
  assert.deepEqual(tags, ["love", "pop"]);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM audio_submissions").get().n, 0, "заявка не создаётся");
});
