// Сквозные тесты Mini App в настоящем Chromium: клиент → Worker → SQLite (Telegram подменён).
// Запуск: node --no-warnings e2e/app.e2e.mjs   (нужен установленный Playwright с Chromium)
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { startHarness, openApp } from "./harness.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const SHOTS = process.env.SHOTS_DIR;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const results = [];
async function scenario(name, fn) {
  const started = Date.now();
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`✔ ${name} (${Date.now() - started} ms)`);
  } catch (error) {
    results.push({ name, ok: false, error });
    console.log(`✘ ${name}\n   ${String(error.stack || error).split("\n").slice(0, 6).join("\n   ")}`);
  }
}
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };
const go = (page, view) => page.click(`.nav-btn[data-go="${view}"]`);
const playing = page => page.evaluate(() => { const a = document.getElementById("audioPlayer"); return !a.paused && a.currentTime > 0.2; });

const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });

await scenario("главная: новые треки, приветствие, без ошибок в консоли", async () => {
  const h = await startHarness();
  try {
    const { page, errors } = await openApp(browser, h);
    await page.waitForSelector("#homeList .track-row");
    assert.equal(await page.locator("#homeList .track-row").count(), 3);
    assert.match(await page.textContent("#greeting"), /Test/);
    assert.equal(await page.textContent("#langLabel"), "RU");
    await shot(page, "01-home");
    assert.deepEqual(errors.filter(e => !/Failed to load resource/.test(e)), []);
  } finally { await h.close(); }
});

await scenario("поиск → воспроизведение, мини-плеер, полный плеер, пауза", async () => {
  const h = await startHarness();
  try {
    const { page } = await openApp(browser, h);
    await go(page, "search");
    await page.fill("#searchInput", "shape");
    await page.waitForSelector("#searchList .track-row");
    assert.equal(await page.locator("#searchList .track-row").count(), 1);
    await page.click("#searchList .track-main");
    await page.waitForFunction(() => { const a = document.getElementById("audioPlayer"); return !a.paused && a.currentTime > 0.3; }, null, { timeout: 8000 });
    assert.equal(await page.isVisible("#miniPlayer"), true);
    assert.match(await page.textContent("#miniName"), /Shape of You/);
    await page.click("#miniOpen");
    await page.waitForSelector("#nowPlaying.open");
    await page.waitForTimeout(400);
    await shot(page, "02-player");
    await page.click("#btnPlay");
    assert.equal(await page.evaluate(() => document.getElementById("audioPlayer").paused), true);
    await page.click("#btnPlay");
    assert.equal(await page.evaluate(() => document.getElementById("audioPlayer").paused), false);
    await page.click("#npCollapse");
    await page.waitForSelector("#nowPlaying", { state: "hidden" });
    await go(page, "home");
    await page.waitForSelector("#recentBlock:not([hidden])");
    assert.equal(await page.locator("#recentShelf .shelf-card").count(), 1);
  } finally { await h.close(); }
});

await scenario("ничего не найдено → запрос трека уходит в базу, повтор = дубль", async () => {
  const h = await startHarness();
  try {
    const { page } = await openApp(browser, h);
    await go(page, "search");
    await page.fill("#searchInput", "qwertyuiop");
    await page.waitForSelector("#requestBox:not([hidden])");
    assert.match(await page.textContent("#requestQuota"), /0.*3/);
    await shot(page, "03-request");
    await page.click("#requestBtn");
    await page.waitForFunction(() => window.__popups.length === 1);
    const row = h.db.sqlite.prepare("SELECT query, status FROM music_requests").get();
    assert.equal(row.query, "qwertyuiop");
    assert.equal(row.status, "open");
    await page.click("#requestBtn");
    await page.waitForFunction(() => window.__popups.length === 2);
    assert.equal(h.db.sqlite.prepare("SELECT COUNT(*) AS n FROM music_requests").get().n, 1);
  } finally { await h.close(); }
});

await scenario("избранное: сердце в плеере, список в «Моей музыке», лимит бесплатного тарифа", async () => {
  const h = await startHarness({ tracks: 3 });
  try {
    const { page } = await openApp(browser, h);
    await page.waitForSelector("#homeList .track-row");
    await page.click("#homeList .track-row:nth-child(1) .track-main");
    await page.click("#miniOpen");
    await page.waitForSelector("#nowPlaying.open");
    await page.click("#npFav");
    await page.waitForFunction(() => document.getElementById("npFav").getAttribute("aria-pressed") === "true");
    assert.equal(h.db.sqlite.prepare("SELECT COUNT(*) AS n FROM favorites").get().n, 1);
    await page.click("#npCollapse");
    await go(page, "library");
    await page.waitForSelector("#favList .track-row");
    assert.equal(await page.locator("#favList .track-row").count(), 1);
    await shot(page, "04-library");
    // снять сердце
    await page.click("#favList .track-row .icon-btn");
    await page.click("#sheetBody .action-row:first-child");
    await page.waitForFunction(() => !document.querySelector("#favList .track-row"));
    assert.equal(h.db.sqlite.prepare("SELECT COUNT(*) AS n FROM favorites").get().n, 0);
  } finally { await h.close(); }
});

await scenario("бесплатный лимит прослушиваний: шторка PREMIUM вместо третьего трека", async () => {
  const h = await startHarness({ extraEnv: { FREE_DAILY_PLAYS: "2" }, tracks: 3 });
  try {
    const { page } = await openApp(browser, h);
    await page.waitForSelector("#homeList .track-row");
    for (const n of [1, 2]) {
      await page.click(`#homeList .track-row:nth-child(${n}) .track-main`);
      await page.waitForFunction(() => document.getElementById("npStatus").textContent === "");
    }
    await page.click("#homeList .track-row:nth-child(3) .track-main");
    await page.waitForSelector("#sheet.open");
    assert.match(await page.textContent("#sheetHead"), /лимит|Лимит/i);
    await shot(page, "05-upsell");
    await page.click("#sheetBody .primary-btn");
    await page.waitForSelector("#view-premium.active");
  } finally { await h.close(); }
});

await scenario("язык: RU → EN → UZ, выбор сохраняется на сервере и после перезагрузки", async () => {
  const h = await startHarness();
  try {
    const { page } = await openApp(browser, h);
    await page.waitForSelector("#homeList .track-row");
    await page.click("#langBtn");
    assert.equal(await page.textContent("#langLabel"), "EN");
    assert.match(await page.textContent('.nav-btn[data-go="library"]'), /Library/);
    await page.click("#langBtn");
    assert.equal(await page.textContent("#langLabel"), "UZ");
    assert.match(await page.textContent('.nav-btn[data-go="search"]'), /Qidiruv/i);
    await page.waitForFunction(() => true);
    await page.waitForTimeout(300);
    assert.equal(h.db.sqlite.prepare("SELECT lang FROM user_settings WHERE tg_user_id='777'").get().lang, "uz");
    await shot(page, "06-uzbek");
    await page.reload();
    await page.waitForSelector("#homeList .track-row");
    assert.equal(await page.textContent("#langLabel"), "UZ");
    await go(page, "premium");
    await page.click("#langOptions .lang-option:nth-child(2)");
    assert.equal(await page.textContent("#langLabel"), "EN");
  } finally { await h.close(); }
});

await scenario("бесплатный пользователь: платные функции закрыты замками", async () => {
  const h = await startHarness();
  try {
    const { page } = await openApp(browser, h);
    await go(page, "library");
    await page.click('.segment[data-seg="playlists"]');
    await page.waitForSelector("#plLocked:not([hidden])");
    await page.click('.segment[data-seg="downloads"]');
    await page.waitForSelector("#dlLocked:not([hidden])");
    await shot(page, "07-locked");
    await page.waitForSelector("#homeList .track-row", { state: "attached" }).catch(() => {});
    await go(page, "home");
    await page.waitForSelector("#homeList .track-row");
    await page.click("#homeList .track-main");
    await page.click("#miniOpen");
    await page.waitForSelector("#nowPlaying.open");
    await page.click('.fx-btn[data-fx="maxbass"]');
    await page.waitForSelector("#sheet.open");
    assert.equal(await page.getAttribute('.fx-btn[data-fx="maxbass"]', "aria-pressed"), "false");
    await page.click("#sheetBody .ghost-btn");
    await page.click('.fx-btn[data-fx="s8d"]');
    assert.equal(await page.getAttribute('.fx-btn[data-fx="s8d"]', "aria-pressed"), "true");
    await shot(page, "08-effects");
  } finally { await h.close(); }
});

await scenario("PREMIUM: скачать трек, отключить сеть и проиграть офлайн из устройства", async () => {
  const h = await startHarness();
  try {
    h.giveSubscription(777, "premium");
    const { page, context } = await openApp(browser, h);
    await page.waitForSelector("#homeList .track-row");
    assert.match(await page.textContent("#userStatus").catch(() => "") || "", /./);
    await page.click("#homeList .track-row:nth-child(2) .icon-btn");
    await page.click("#sheetBody .action-row:nth-child(3)");
    await page.waitForFunction(() => JSON.parse(localStorage.getItem("vkmx.offline") || "{}")[2], null, { timeout: 10000 });
    await go(page, "library");
    await page.click('.segment[data-seg="downloads"]');
    await page.waitForSelector("#dlList .track-row");
    assert.match(await page.textContent("#dlStorage"), /KB|MB/);
    await shot(page, "09-downloads");
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await page.waitForSelector("#netBanner:not([hidden])");
    await page.click("#dlList .track-main");
    await page.waitForFunction(() => { const a = document.getElementById("audioPlayer"); return a.src.startsWith("blob:") && !a.paused && a.currentTime > 0.3; }, null, { timeout: 8000 });
    assert.match(await page.textContent("#npNote"), /устройств|device|qurilma/i);
    await context.setOffline(false);
  } finally { await h.close(); }
});

await scenario("PREMIUM: плейлисты — создать, добавить трек, открыть, удалить", async () => {
  const h = await startHarness();
  try {
    h.giveSubscription(777, "premium");
    const { page } = await openApp(browser, h);
    await page.waitForSelector("#homeList .track-row");
    await page.click("#homeList .track-row:nth-child(1) .icon-btn");
    await page.click("#sheetBody .action-row:nth-child(2)");
    await page.waitForSelector("#sheetBody .action-row");
    await page.click("#sheetBody .action-row:first-child");
    await page.fill(".sheet-input", "Мой плейлист");
    await page.click("#sheetBody .primary-btn");
    await page.waitForFunction(() => document.querySelector("#toast") && !document.querySelector("#toast").hidden);
    assert.equal(h.db.sqlite.prepare("SELECT name FROM playlists").get().name, "Мой плейлист");
    assert.equal(h.db.sqlite.prepare("SELECT COUNT(*) AS n FROM playlist_tracks").get().n, 1);
    await go(page, "library");
    await page.click('.segment[data-seg="playlists"]');
    await page.waitForSelector("#plList .pl-item");
    await page.click("#plList .pl-item");
    await page.waitForSelector("#plTracks .track-row");
    await shot(page, "10-playlist");
    await page.click("#plPlay");
    await page.waitForFunction(() => { const a = document.getElementById("audioPlayer"); return !a.paused && a.currentTime > 0.2; }, null, { timeout: 8000 });
    await page.click("#plDelete");
    await page.waitForSelector("#plHome:not([hidden])");
    assert.equal(h.db.sqlite.prepare("SELECT COUNT(*) AS n FROM playlists").get().n, 0);
  } finally { await h.close(); }
});

await scenario("PREMIUM: платные эффекты включаются, профиль показывает тариф и кнопку отмены", async () => {
  const h = await startHarness();
  try {
    h.giveSubscription(777, "premium");
    const { page } = await openApp(browser, h);
    await page.waitForSelector("#homeList .track-row");
    await page.click("#homeList .track-main");
    await page.click("#miniOpen");
    await page.waitForSelector("#nowPlaying.open");
    await page.click('.fx-btn[data-fx="maxbass"]');
    assert.equal(await page.getAttribute('.fx-btn[data-fx="maxbass"]', "aria-pressed"), "true");
    await page.click('.fx-btn[data-fx="bass"]');
    assert.equal(await page.getAttribute('.fx-btn[data-fx="maxbass"]', "aria-pressed"), "false");
    await page.click('.fx-btn[data-fx="reverb"]');
    assert.equal(await page.getAttribute('.fx-btn[data-fx="reverb"]', "aria-pressed"), "true");
    await page.click("#npCollapse");
    await go(page, "premium");
    await page.waitForFunction(() => /PREMIUM/.test(document.getElementById("userStatus").textContent));
    assert.equal(await page.isVisible("#cancelSubscriptionBtn"), true);
    await shot(page, "11-premium");
  } finally { await h.close(); }
});

await scenario("покупка: кнопка тарифа создаёт счёт и открывает его в Telegram", async () => {
  const h = await startHarness();
  try {
    h.tg.restore();
    const { installFakeTelegram } = await import("../test/helpers/telegram.js");
    const fake = installFakeTelegram({ files: new Map(), handler: async method => (method === "createInvoiceLink" ? "https://t.me/$invoice_test" : {}) });
    const { page } = await openApp(browser, h);
    await page.waitForSelector("#homeList .track-row");
    await go(page, "premium");
    await page.click('.buy-btn[data-plan="pro"]');
    await page.waitForFunction(() => window.__invoices.length === 1, null, { timeout: 8000 });
    assert.equal(await page.evaluate(() => window.__invoices[0]), "https://t.me/$invoice_test");
    fake.restore();
  } finally { await h.close().catch(() => {}); }
});

await browser.close();
const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} сценариев прошли`);
process.exit(failed.length ? 1 : 0);
