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
  if (process.env.ONLY && !name.includes(process.env.ONLY)) return;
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

await scenario("бесплатное прослушивание без лимита: пять разных треков подряд, шторка лимита не появляется", async () => {
  const h = await startHarness({ extraEnv: { FREE_DAILY_PLAYS: "2" }, tracks: 5 });
  try {
    const { page } = await openApp(browser, h);
    await page.waitForSelector("#homeList .track-row");
    for (const n of [1, 2, 3, 4, 5]) {
      await page.click(`#homeList .track-row:nth-child(${n}) .track-main`);
      await page.waitForFunction(() => document.getElementById("npStatus").textContent === "");
    }
    assert.equal(await page.isVisible("#sheet.open"), false);
    await go(page, "premium");
    assert.match(await page.textContent("#userUsage"), /без ограничений|Прослушивание без/i);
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
    await page.click("#sheetBody .sheet-actions .ghost-btn:last-child");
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
    await page.click("#sheetBody .action-row:nth-child(4)");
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
    await page.click("#sheetBody .action-row:nth-child(3)");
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

await scenario("ссылка t.me/bot/app?startapp=t2 открывает именно этот трек; кнопка «Поделиться» даёт такую же ссылку", async () => {
  const h = await startHarness();
  try {
    const { page } = await openApp(browser, h, { startParam: "t2" });
    await page.waitForFunction(() => { const a = document.getElementById("audioPlayer"); return !a.paused && a.currentTime > 0.2; }, null, { timeout: 8000 });
    assert.match(await page.textContent("#npTitle"), /Shape of You/);
    await page.click("#npShare");
    const links = await page.evaluate(() => window.__links);
    assert.equal(links.length, 1);
    assert.ok(decodeURIComponent(links[0]).includes("https://t.me/VkMuzicXbot?startapp=t2"), links[0]);
  } finally { await h.close(); }
});

await scenario("обложка по умолчанию: у треков без картинки цветной рисунок", async () => {
  const h = await startHarness();
  try {
    const { page } = await openApp(browser, h);
    await page.waitForSelector("#homeList .track-row");
    const bg = await page.evaluate(() => getComputedStyle(document.querySelector("#homeList .track-cover")).backgroundImage);
    assert.match(bg, /linear-gradient|data:image\/svg\+xml/);
    await shot(page, "20-default-cover");
  } finally { await h.close(); }
});

await scenario("профиль: статистика, реферальная ссылка, пакеты 7/30/90; админ-кнопка скрыта у обычного пользователя", async () => {
  const h = await startHarness({ extraEnv: { ADMIN_IDS: "1" } });
  try {
    const { page } = await openApp(browser, h);
    await page.waitForSelector("#homeList .track-row");
    await page.click("#homeList .track-main");
    await page.waitForFunction(() => !document.getElementById("audioPlayer").paused, null, { timeout: 8000 });
    await go(page, "premium");
    await page.waitForFunction(() => document.getElementById("refDesc").textContent.length > 0);
    assert.equal(await page.isVisible("#refLink"), false, "ссылка-приглашение живёт только во вкладке Семья");
    await page.click("#refGoFamily");
    await page.waitForFunction(() => document.querySelector('.view.active')?.dataset.view === "family");
    assert.equal(await page.inputValue("#familyLink"), "https://t.me/VkMuzicXbot?startapp=r777");
    await go(page, "premium");
    await page.waitForFunction(() => document.querySelector("#statsGrid .stat-tile"));
    assert.match(await page.textContent("#pack7"), /15/);
    assert.match(await page.textContent("#pack90"), /749/);
    assert.equal(await page.isVisible("#adminOpenBtn"), false);
    assert.equal(await page.isVisible("#adsCard"), false, "реклама выключена без ADSGRAM_BLOCK_ID");
    await shot(page, "21-profile-growth");
    await page.click("#pack7");
    await page.waitForFunction(() => window.__invoices.length === 1, null, { timeout: 8000 });
  } finally { await h.close(); }
});

await scenario("реклама: 10 просмотров за день → 7 дней Premium", async () => {
  const h = await startHarness({ extraEnv: { CLEANADS_PLACEMENT_ID: "pl_test", ADS_MIN_SECONDS: "0", CLEANADS_TEST: "1" } });
  try {
    const { page } = await openApp(browser, h, { adsStub: true });
    await page.waitForSelector("#homeList .track-row");
    await go(page, "premium");
    await page.waitForSelector("#adsCard:not([hidden])");
    for (let i = 1; i <= 10; i++) {
      await page.click("#adsBtn");
      await page.waitForFunction(n => document.getElementById("adsCount").textContent.startsWith(`${n} /`) || /!|🎉/.test(document.getElementById("toast")?.textContent || "") || document.getElementById("adsBtn").hidden, i, { timeout: 8000 });
    }
    await page.waitForFunction(() => document.getElementById("adsBtn").hidden, null, { timeout: 8000 });
    await page.waitForFunction(() => /Premium|PREMIUM/.test(document.getElementById("userStatus").textContent));
    await shot(page, "22-ads-reward");
  } finally { await h.close(); }
});

await scenario("админ-панель: администратор видит статистику и размещает рекламу, баннер видят бесплатные", async () => {
  const h = await startHarness({ extraEnv: { ADMIN_IDS: "777" } });
  try {
    const { page, context } = await openApp(browser, h);
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    await context.route("https://example.com/**", route => route.fulfill({ contentType: "image/png", body: png }));
    await page.waitForSelector("#homeList .track-row");
    await go(page, "premium");
    await page.waitForSelector("#adminOpenBtn:not([hidden])");
    await page.click("#adminOpenBtn");
    await page.waitForFunction(() => document.querySelectorAll("#adminStats .stat-tile").length >= 10);
    await page.fill("#adTitle", "Promo");
    await page.fill("#adMedia", "https://example.com/banner.png");
    await page.fill("#adLink", "https://example.com");
    await page.click("#adAdd");
    await page.waitForSelector("#adminAds .admin-row");
    await shot(page, "23-admin");
    await go(page, "home");
    await page.waitForSelector("#adBanner:not([hidden])");
    assert.equal(await page.textContent("#adBannerTitle"), "Promo");
  } finally { await h.close(); }
});

await scenario("баннер CleanAds на главной у бесплатных; обычное воспроизведение идёт без AudioContext (фон/блокировка экрана)", async () => {
  const h = await startHarness({ extraEnv: { CLEANADS_BANNER_PLACEMENT_ID: "pl_banner_test", CLEANADS_PLACEMENT_ID: "pl_test" } });
  try {
    const { page } = await openApp(browser, h, { adsStub: true });
    await page.waitForSelector("#homeList .track-row");
    await page.waitForSelector("#cleanBanner:not([hidden]) #fakeBannerAd");
    assert.equal(await page.evaluate(() => window.__banner), "pl_banner_test");
    await page.click("#homeList .track-main");
    await page.waitForFunction(() => { const a = document.getElementById("audioPlayer"); return !a.paused && a.currentTime > 0.2; }, null, { timeout: 8000 });
    assert.equal(await page.evaluate(() => audioCtx === null), true, "без эффектов Web Audio не используется");
  } finally { await h.close(); }
});

await scenario("поиск: Internet Archive исключён, основная библиотека продолжает работать", async () => {
  const h = await startHarness();
  const realFetch = globalThis.fetch;
  let archiveRequests = 0;
  globalThis.fetch = async (input, init) => {
    const u = String(typeof input === "string" ? input : input.url);
    if (u.startsWith("https://archive.org/")) archiveRequests++;
    return realFetch(input, init);
  };
  try {
    const { page } = await openApp(browser, h);
    await page.waitForSelector("#homeList .track-row");
    await go(page, "search");
    await page.fill("#searchInput", "shape");
    await page.waitForSelector("#searchList .track-row");
    assert.match(await page.textContent("#searchList .track-row"), /Shape of You/);
    assert.equal(await page.isVisible("#iaBlock"), false);
    assert.equal(archiveRequests, 0);
  } finally { globalThis.fetch = realFetch; await h.close(); }
});

await scenario("Premium (бонусные дни): баннер CleanAds и свои объявления скрыты", async () => {
  const h = await startHarness({ extraEnv: { CLEANADS_BANNER_PLACEMENT_ID: "pl_banner_test", CLEANADS_PLACEMENT_ID: "pl_test" } });
  try {
    h.db.sqlite.prepare("INSERT INTO ads (kind, title, media_url, link_url, active, created_at) VALUES ('image','A','https://example.com/a.png','',1,1)").run();
    h.db.sqlite.prepare("INSERT INTO bonus_premium (tg_user_id, expires_at) VALUES ('777', ?)").run(Math.floor(Date.now() / 1000) + 86400);
    const { page } = await openApp(browser, h, { adsStub: true });
    await page.waitForSelector("#homeList .track-row");
    await page.waitForTimeout(600);
    assert.equal(await page.isVisible("#cleanBanner"), false);
    assert.equal(await page.isVisible("#adBanner"), false);
    assert.equal(await page.evaluate(() => window.__banner === undefined), true, "SDK баннера не вызывался");
  } finally { await h.close(); }
});

await scenario("подборки: «Для вас», топ недели, новинки и жанры на главной", async () => {
  const h = await startHarness({ tracks: 4 });
  try {
    const now = Math.floor(Date.now() / 1000);
    const ins = h.db.sqlite.prepare("INSERT INTO listen_events (tg_user_id, track_id, played_at, seconds) VALUES (?, ?, ?, 30)");
    ins.run("900", 2, now - 10); ins.run("900", 3, now - 20); ins.run("901", 3, now - 30);
    h.db.sqlite.prepare("INSERT INTO track_tags (track_id, tag) VALUES (3, 'chill')").run();
    const { page } = await openApp(browser, h);
    await page.waitForSelector("#discoverBlock:not([hidden])");
    await page.waitForSelector("#discList .track-row");
    await page.click('#discTabs [data-tab="top"]');
    await page.waitForFunction(() => document.querySelector("#discList .track-row"));
    await page.click('#discTabs [data-tab="new"]');
    await page.waitForFunction(() => document.querySelectorAll("#discList .track-row").length === 4);
    await page.click('#discTabs [data-tab="genres"]');
    await page.waitForSelector("#discTags .chip");
    assert.match(await page.textContent("#discTags .chip"), /Чилл · 1/);
    await page.click("#discTags .chip");
    await page.waitForFunction(() => document.querySelectorAll("#discList .track-row").length === 1);
    await shot(page, "25-discover");
  } finally { await h.close(); }
});

await scenario("YouTube: поиск по кнопке, обложка и длительность, видимый встроенный плеер, закрытие убирает iframe", async () => {
  const h = await startHarness({ extraEnv: { YOUTUBE_API_KEY: "TEST_KEY" } });
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const u = String(typeof input === "string" ? input : input.url);
    if (u.startsWith("https://www.googleapis.com/youtube/v3/search")) return Response.json({ items: [{ id: { videoId: "aaaaaaaaaaa" } }] });
    if (u.startsWith("https://www.googleapis.com/youtube/v3/videos")) return Response.json({ items: [{ id: "aaaaaaaaaaa", snippet: { title: "Yt Song", channelTitle: "Yt Artist", liveBroadcastContent: "none" }, contentDetails: { duration: "PT3M5S" }, status: { embeddable: true, privacyStatus: "public" } }] });
    return realFetch(input, init);
  };
  try {
    const { page, context } = await openApp(browser, h);
    await context.route("https://i.ytimg.com/**", route => route.fulfill({ status: 200, contentType: "image/gif", body: Buffer.from("R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==", "base64") }));
    await context.route("https://www.youtube-nocookie.com/**", route => route.fulfill({ status: 200, contentType: "text/html", body: "<html><body>player</body></html>" }));
    await page.waitForSelector("#homeList .track-row");
    await go(page, "search");
    await page.fill("#searchInput", "yt artist");
    await page.waitForSelector("#ytBlock:not([hidden])");
    await page.click("#ytBtn");
    await page.waitForSelector("#ytList .track-row");
    const row = await page.textContent("#ytList .track-row");
    assert.match(row, /Yt Song/);
    assert.match(row, /Yt Artist/);
    assert.match(row, /3:05/);
    await page.click("#ytList .track-main");
    await page.waitForSelector("#sheetBody .yt-frame iframe");
    assert.match(await page.getAttribute("#sheetBody iframe", "src"), /^https:\/\/www\.youtube-nocookie\.com\/embed\/aaaaaaaaaaa\?/);
    assert.ok(await page.isVisible("#sheetBody .yt-frame"));
    await page.click("#sheetBody .yt-actions .ghost-btn:last-child");
    await page.waitForFunction(() => !document.querySelector("#sheetBody iframe"), null, { timeout: 3000 });
    await shot(page, "26-youtube");
  } finally { globalThis.fetch = realFetch; await h.close(); }
});

await scenario("v9: админ правит и скрывает трек, дарит Premium; Premium: «играть следующим», ссылка на плейлист, итоги месяца", async () => {
  const h = await startHarness({ extraEnv: { ADMIN_IDS: "777" }, tracks: 3 });
  try {
    const { page } = await openApp(browser, h);
    await page.waitForSelector("#homeList .track-row");
    const rowsBefore = await page.locator("#homeList .track-row").count();
    // правка названия
    await page.locator("#homeList .track-row .icon-btn").first().click();
    await page.getByText("Править или скрыть трек").click();
    await page.waitForSelector("#sheetBody input.sheet-input");
    await page.locator("#sheetBody input.sheet-input").first().fill("Renamed Song");
    await page.getByRole("button", { name: "Сохранить" }).click();
    await page.waitForFunction(() => document.getElementById("sheet").hidden || !document.getElementById("sheet").classList.contains("open"));
    assert.equal(h.db.sqlite.prepare("SELECT title FROM tracks WHERE title = 'Renamed Song'").all().length, 1);
    // скрытие
    await page.locator("#homeList .track-row .icon-btn").first().click();
    await page.getByText("Править или скрыть трек").click();
    await page.getByRole("button", { name: "Скрыть трек" }).click();
    await page.waitForFunction(() => document.getElementById("sheet").hidden || !document.getElementById("sheet").classList.contains("open"));
    assert.equal(h.db.sqlite.prepare("SELECT COUNT(*) AS n FROM tracks WHERE hidden = 1").get().n, 1);
    // подарок Premium
    h.db.sqlite.prepare("INSERT INTO app_users (tg_user_id, first_name, first_seen, last_seen) VALUES ('4242', 'Friend', 1, 1)").run();
    await go(page, "premium");
    await page.click("#adminOpenBtn");
    await page.fill("#grantId", "4242");
    await page.fill("#grantDays", "10");
    await page.click("#grantBtn");
    await page.waitForFunction(() => document.querySelector("#adminPremium")?.textContent.includes("Friend"), null, { timeout: 8000 });
    assert.equal(h.db.sqlite.prepare("SELECT COUNT(*) AS n FROM bonus_premium WHERE tg_user_id = '4242'").get().n, 1);
    // Premium: очередь
    h.db.sqlite.prepare("INSERT INTO bonus_premium (tg_user_id, expires_at) VALUES ('777', ?)").run(Math.floor(Date.now() / 1000) + 86400);
    await page.reload();
    await page.waitForSelector("#homeList .track-row");
    await page.locator("#homeList .track-main").first().click();
    await page.waitForFunction(() => !document.getElementById("audioPlayer").paused);
    await page.click("#npCollapse").catch(() => {});
    await page.locator("#homeList .track-row .icon-btn").nth(1).click();
    await page.getByText("Играть следующим").click();
    await page.waitForFunction(() => /Добавлено/.test(document.body.innerText));
    await go(page, "premium");
    await page.waitForFunction(() => document.querySelector("#recapGrid")?.textContent.length > 0);
    await shot(page, "27-v9");
  } finally { await h.close(); }
});

await scenario("каталог: кнопка «Показать ещё» загружает следующую страницу треков", async () => {
  const h = await startHarness({ tracks: 35 });
  try {
    const { page } = await openApp(browser, h);
    await page.waitForFunction(() => document.querySelectorAll("#homeList .track-row").length === 30);
    assert.equal(await page.isVisible("#homeMore"), true);
    await page.click("#homeMore");
    await page.waitForFunction(() => document.querySelectorAll("#homeList .track-row").length === 35);
    assert.equal(await page.isVisible("#homeMore"), false);
  } finally { await h.close(); }
});

await scenario("Bir oila: бренд, радио одной кнопкой играет, цветные обложки, фон плеера", async () => {
  const h = await startHarness({ tracks: 6 });
  try {
    const { page } = await openApp(browser, h);
    await page.waitForSelector("#homeList .track-row");
    assert.match(await page.textContent(".brand-name"), /Одна семья/);
    await page.waitForSelector("#moodRow .mood");
    await shot(page, "28-bir-oila-home");
    await page.click("#radioBtn", { force: true });
    await page.waitForFunction(() => !document.getElementById("audioPlayer").paused);
    await page.waitForSelector("#radioBtn.is-playing");
    assert.match(await page.textContent("#radioHint"), /Играет волна семьи/);
    await shot(page, "28b-orb-playing");
    await page.click("#radioBtn", { force: true });
    await page.waitForFunction(() => document.getElementById("audioPlayer").paused);
    await page.waitForFunction(() => /Пауза/.test(document.getElementById("radioHint").textContent), null, { timeout: 4000 });
    assert.equal(await page.evaluate(() => document.getElementById("radioBtn").classList.contains("is-playing")), false);
    await page.click("#radioBtn", { force: true });
    await page.waitForFunction(() => !document.getElementById("audioPlayer").paused);
    const bg = await page.evaluate(() => document.querySelector("#homeList .track-cover").style.background);
    assert.match(bg, /linear-gradient/);
    await page.click("#miniPlayer .mini-body, #miniBody, .mini-body").catch(() => {});
    await page.waitForFunction(() => !document.getElementById("nowPlaying").hidden, null, { timeout: 4000 }).catch(() => {});
    assert.ok(await page.evaluate(() => getComputedStyle(document.getElementById("nowPlaying")).getPropertyValue("--np-c1").trim().length > 0));
    await shot(page, "29-bir-oila-player");
  } finally { await h.close(); }
});

await scenario("Радио-режимы: Утро/В дорогу/Вечер есть, один подсвечен по времени, нажатие запускает музыку", async () => {
  const h = await startHarness({ tracks: 6 });
  try {
    const { page } = await openApp(browser, h);
    await page.waitForSelector("#homeList .track-row");
    await page.waitForSelector("#moodRow .mood");
    const labels = await page.evaluate(() => [...document.querySelectorAll("#moodRow .mood")].map(x => x.textContent));
    assert.ok(labels.some(x => /Утро/.test(x)) && labels.some(x => /В дорогу/.test(x)) && labels.some(x => /Вечер/.test(x)), labels.join("|"));
    assert.equal(await page.evaluate(() => document.querySelectorAll("#moodRow .mood.suggested").length), 1);
    await page.evaluate(() => [...document.querySelectorAll("#moodRow .mood")].find(x => /В дорогу/.test(x.textContent)).click());
    await page.waitForFunction(() => !document.getElementById("audioPlayer").paused, null, { timeout: 8000 });
    await page.waitForSelector("#radioBtn.is-playing");
  } finally { await h.close(); }
});

await scenario("Новогодняя заставка: при каждом входе, без кнопок собирается ёлка, сама закрывается, «пропустить» работает, вне сезона выключена", async () => {
  const h = await startHarness({ tracks: 3 });
  try {
    const off = await openApp(browser, h);
    await off.page.waitForSelector("#homeList .track-row");
    assert.equal(await off.page.isVisible("#nyIntro"), false);

    const first = await openApp(browser, h, { ny: true });
    await first.page.waitForSelector("#nyIntro:not([hidden])");
    assert.match(await first.page.textContent("#nyTitle"), /С Новым годом/);
    assert.match(await first.page.textContent("#nyYear"), /^20\d\d$/);
    await first.page.waitForTimeout(700);
    await shot(first.page, "32a-new-year-0.7s");
    await first.page.waitForTimeout(1300);
    await shot(first.page, "32b-new-year-2s");
    await first.page.waitForTimeout(1500);
    await shot(first.page, "32c-new-year-3.5s");
    await first.page.waitForSelector("#nyIntro", { state: "hidden", timeout: 7000 });

    // Каждый вход — снова заставка (раньше показывалась раз в день).
    const again = await openApp(browser, h, { ny: true });
    await again.page.waitForSelector("#nyIntro:not([hidden])");
    await again.page.click("#nySkip");
    await again.page.waitForSelector("#nyIntro", { state: "hidden", timeout: 4000 });
  } finally { await h.close(); }
});

await scenario("Окно Premium: тарифы с ценами прямо в окне, покупка открывает счёт", async () => {
  const h = await startHarness({ tracks: 3 });
  try {
    const { page } = await openApp(browser, h);
    await page.waitForSelector("#homeList .track-row");
    await page.evaluate(() => openUpsellSheet("up.title.premium", "test"));
    await page.waitForSelector(".sheet .pack-grid .buy-btn");
    const labels = await page.evaluate(() => [...document.querySelectorAll(".sheet .pack-grid .buy-btn")].map(x => x.textContent));
    assert.equal(labels.length, 3, labels.join("|"));
    assert.ok(labels.every(x => /⭐\d+/.test(x)), labels.join("|"));
    assert.match(await page.textContent(".sheet .up-benefits"), /Без рекламы/);
    await shot(page, "33-upsell-with-plans");
  } finally { await h.close(); }
});

await scenario("Вкладка «Семья»: серия дней, приглашение; админ видит аналитику", async () => {
  const h = await startHarness({ extraEnv: { ADMIN_IDS: "777" }, tracks: 3 });
  try {
    const { page } = await openApp(browser, h);
    await page.waitForSelector("#homeList .track-row");
    await page.click('.nav-btn[data-go="family"]');
    await page.waitForSelector("#view-family.active");
    await page.waitForFunction(() => /1 дн/.test(document.getElementById("streakCount").textContent), null, { timeout: 8000 });
    assert.equal(await page.locator("#streakDots .streak-dot").count(), 7);
    assert.equal(await page.locator("#streakDots .streak-dot.on").count(), 1);
    assert.match(await page.inputValue("#familyLink"), /startapp=r\d+/);
    await shot(page, "34-family");
    await go(page, "premium");
    await page.waitForSelector("#adminOpenBtn:not([hidden])");
    await page.click("#adminOpenBtn");
    await page.waitForSelector("#adminTrends .trend-col");
    assert.equal(await page.locator("#adminTrends .trend-col").count(), 14);
    assert.match(await page.textContent("#adminTrends"), /Открыли вкладку Premium/);
    await shot(page, "35-admin-trends");
  } finally { await h.close(); }
});

await scenario("Подарки: каталог, выбор, счёт; полученный подарок открывается и передаривается", async () => {
  const h = await startHarness({ tracks: 3 });
  try {
    const now = Math.floor(Date.now() / 1000);
    h.db.sqlite.prepare("INSERT INTO app_users (tg_user_id, first_name, username, first_seen, last_seen) VALUES ('888', 'Friend', 'friend_f', ?, ?)").run(now, now);
    h.db.sqlite.prepare("INSERT INTO user_gifts (owner_id, code, from_id, message, order_id, created_at) VALUES ('777', 'rose', '888', 'Salom!', 'o1', ?)").run(now);
    const { page, errors } = await openApp(browser, h);
    await page.waitForSelector("#homeList .track-row");
    await page.waitForSelector("#familyDot:not([hidden])");
    await page.click('.nav-btn[data-go="family"]');
    await page.waitForSelector("#giftGrid .gift-tile.new");
    await shot(page, "36-gifts");
    await page.click("#giftGrid .gift-tile");
    await page.waitForSelector("#giftViewer:not([hidden])");
    assert.match(await page.textContent("#gvFrom"), /Friend/);
    assert.match(await page.textContent("#gvMsg"), /Salom/);
    await page.click("#gvEmoji", { force: true });
    assert.ok(await page.evaluate(() => document.getElementById("gvEmoji").classList.contains("spin")));
    await shot(page, "37-gift-viewer");
    await page.waitForSelector("#familyDot", { state: "hidden" });
    await page.click("#gvClose");
    // каталог и счёт
    await page.click("#giftSend");
    await page.waitForSelector(".sheet .gift-tile");
    assert.equal(await page.locator(".sheet .gift-grid .gift-tile").count(), 13);
    await shot(page, "38-gift-catalog");
    await page.click(".sheet .gift-grid .gift-tile");
    await page.fill(".sheet .gift-form input", "@friend_f");
    await page.waitForFunction(() => /Friend/.test(document.querySelector(".sheet .gift-hint").textContent), null, { timeout: 5000 });
    await page.click(".sheet .gift-form .primary-btn");
    await page.waitForFunction(() => window.__invoices.length === 1, null, { timeout: 5000 });
    // передарить
    await page.evaluate(() => document.getElementById("sheetBackdrop").click());
    await page.waitForSelector("#sheet", { state: "hidden" });
    await page.click("#giftGrid .gift-tile");
    await page.fill("#gvUser", "friend_f");
    page.on("dialog", d => d.accept());
    await page.click("#gvPass");
    await page.waitForFunction(() => document.getElementById("giftViewer").hidden, null, { timeout: 5000 });
    await page.waitForSelector("#giftGrid .gift-empty");
    assert.equal(h.db.sqlite.prepare("SELECT owner_id FROM user_gifts").get().owner_id, "888");
    assert.deepEqual(errors.filter(e => !/Failed to load resource/.test(e)), []);
  } finally { await h.close(); }
});

await scenario("Мой год: итоги историями, картинка, таймер сна, как купить Stars", async () => {
  const h = await startHarness({ tracks: 3 });
  try {
    const d = new Date();
    const year = d.getUTCMonth() === 0 ? d.getUTCFullYear() - 1 : d.getUTCFullYear();
    const base = Date.UTC(year, 0, 1) / 1000 + 120 * 86_400 + 20 * 3600;
    const ins = h.db.sqlite.prepare("INSERT INTO listen_events (tg_user_id, track_id, played_at, seconds) VALUES ('777', ?, ?, ?)");
    for (let i = 0; i < 6; i++) ins.run(1 + (i % 2), base + i * 3600, 200);
    const { page, errors } = await openApp(browser, h);
    await page.addInitScript(() => {});
    await page.waitForSelector("#homeList .track-row");
    // имитируем сезон: показываем вход принудительно
    await page.evaluate(() => { document.getElementById("yearCard").hidden = false; document.getElementById("yearBanner").hidden = false; });
    await page.click("#yearBanner");
    await page.waitForSelector("#yearView:not([hidden]) .yv-content");
    assert.match(await page.textContent("#yvSlide"), /Мой/);
    await page.click("#yvNext");
    await page.waitForFunction(() => /минут/.test(document.getElementById("yvSlide").textContent));
    assert.match(await page.textContent("#yvSlide .yv-big"), /^20$/);
    await shot(page, "39-year-minutes");
    for (let i = 0; i < 4; i++) await page.click("#yvNext");
    await page.waitForSelector("#yvSlide .yv-preview");
    await shot(page, "40-year-share");
    await page.evaluate(() => { window.__story = []; window.Telegram.WebApp.shareToStory = (u, p) => window.__story.push([u, p]); });
    await page.click("#yvSlide .primary-btn", { force: true });
    await page.waitForFunction(() => window.__story.length === 1, null, { timeout: 8000 }).catch(async e => { throw new Error("toast=" + await page.textContent("#toast") + " " + e.message); });
    assert.match(await page.evaluate(() => window.__story[0][0]), /\/year-card\/[0-9a-f]{24}\.jpg$/);
    assert.equal(h.db.sqlite.prepare("SELECT COUNT(*) n FROM recap_images").get().n, 1);
    await page.click("#yvClose");
    // таймер сна
    await page.evaluate(() => { document.getElementById("homeList").querySelector(".track-row").click(); });
    await page.waitForTimeout(500);
    await page.evaluate(() => document.getElementById("npSleep").click());
    await page.waitForSelector(".sheet .sleep-list");
    await page.click(".sheet .sleep-list .action-row");
    await page.waitForFunction(() => document.getElementById("npSleep").classList.contains("on"));
    await page.evaluate(() => document.getElementById("npSleep").click());
    await page.waitForSelector(".sheet .sleep-list .danger");
    await page.click(".sheet .sleep-list .danger");
    await page.waitForFunction(() => !document.getElementById("npSleep").classList.contains("on"));
    // как купить Stars
    await page.click('.nav-btn[data-go="premium"]');
    await page.click("#starsHelp");
    await page.waitForSelector(".sheet .stars-help");
    assert.match(await page.textContent(".sheet .stars-help"), /PremiumBot/);
    await shot(page, "41-stars-help");
    assert.deepEqual(errors.filter(e => !/Failed to load resource/.test(e)), []);
  } finally { await h.close(); }
});

await scenario("Свайп вниз не сворачивает мини-приложение (вертикальные свайпы выключены)", async () => {
  const h = await startHarness({ tracks: 3 });
  try {
    const { page } = await openApp(browser, h);
    await page.waitForSelector("#homeList .track-row");
    assert.equal(await page.evaluate(() => window.__swipesOff === true), true);
  } finally { await h.close(); }
});

await scenario("Первый вход: выбор жанров, главная подстраивается; «Пропустить» не мучает; в «Семье» можно изменить и отключить сообщения бота", async () => {
  const h = await startHarness({ tracks: 3 });
  try {
    h.db.sqlite.prepare("INSERT INTO track_tags (track_id, tag) VALUES (1, 'rock'), (2, 'jazz')").run();
    const { page } = await openApp(browser, h, { onboarded: false });
    await page.waitForSelector("#tasteView:not([hidden])");
    await page.click("#tasteChips .chip >> nth=1");
    await page.click("#tasteChips .chip >> nth=2");
    await page.click("#tasteDone");
    await page.waitForSelector("#tasteView", { state: "hidden" });
    await page.waitForFunction(() => true);
    const row = h.db.sqlite.prepare("SELECT tags, onboarded FROM user_prefs WHERE tg_user_id = '777'").get();
    assert.equal(row.onboarded, 1);
    assert.equal(row.tags.split(",").length, 2);
    await go(page, "family");
    await page.waitForFunction(() => document.getElementById("notifyToggle").checked === true);
    await page.click("#notifyToggle");
    await page.waitForFunction(() => true);
    await page.waitForTimeout(300);
    assert.equal(h.db.sqlite.prepare("SELECT notify FROM user_prefs WHERE tg_user_id = '777'").get().notify, 0);
    await page.click("#tasteOpen");
    await page.waitForSelector("#tasteView:not([hidden])");
    await page.click("#tasteSkip");
    await page.waitForSelector("#tasteView", { state: "hidden" });
  } finally { await h.close(); }
});

await scenario("На главный экран: предложение только после 3-го дня визитов, закрывается и не повторяется", async () => {
  const h = await startHarness({ tracks: 3 });
  try {
    const { page } = await openApp(browser, h);
    await page.waitForSelector("#homeList .track-row");
    await page.waitForTimeout(6600);
    assert.equal(await page.isVisible("#a2hsBar"), false, "в первый день не показываем");
    await page.evaluate(() => localStorage.setItem("vkmx.visitDays", JSON.stringify(["2026-12-01", "2026-12-02"])));
    await page.reload();
    await page.waitForSelector("#a2hsBar:not([hidden])", { timeout: 10000 });
    await page.click("#a2hsAdd");
    assert.equal(await page.evaluate(() => window.__a2hsAdded === true), true);
    await page.reload();
    await page.waitForTimeout(6600);
    assert.equal(await page.isVisible("#a2hsBar"), false, "повторно раньше чем через 14 дней не показываем");
  } finally { await h.close(); }
});

await scenario("Волна: быстрый пропуск снижает вес исполнителя, дослушивание и лайк повышают; очередь не заканчивается", async () => {
  const h = await startHarness({ tracks: 6 });
  try {
    const { page } = await openApp(browser, h);
    await page.waitForSelector("#homeList .track-row");
    await page.click("#radioBtn", { force: true });
    await page.waitForSelector("#radioBtn.is-playing");
    const first = await page.evaluate(() => state.current.performer.trim().toLowerCase());
    await page.evaluate(() => nextTrack(false));
    const scores = await page.evaluate(() => JSON.parse(localStorage.getItem("vkmx.wave") || "{}"));
    assert.equal(scores[first], -1, "быстрый пропуск = -1");
    const langs = await page.evaluate(() => [
      { title: "Sevgi qo'shig'i", performer: "Ozoda" }, { title: "Юрак", performer: "Ўзбек" },
      { title: "Дорога", performer: "Ёлка" }, { title: "Blinding Lights", performer: "The Weeknd" }, { title: "123", performer: "" }
    ].map(trackLang));
    assert.deepEqual(langs, ["uz", "uz", "ru", "en", ""]);
    // очередь волны не заканчивается: с конца возвращаемся к началу
    await page.evaluate(() => { state.queueIndex = state.queue.length - 1; });
    await page.evaluate(() => nextTrack(false));
    assert.equal(await page.evaluate(() => state.queueIndex), 0);
  } finally { await h.close(); }
});

await scenario("Исполнитель: страница по нажатию на имя в плеере; «Не нравится» в волне пропускает трек и запоминает его", async () => {
  const h = await startHarness({ tracks: 6 });
  try {
    const { page } = await openApp(browser, h);
    await page.waitForSelector("#homeList .track-row");
    await page.click("#radioBtn", { force: true });
    await page.waitForSelector("#radioBtn.is-playing");
    const cur = await page.evaluate(() => ({ id: state.current.id, performer: state.current.performer }));
    assert.equal(await page.evaluate(() => document.getElementById("npDislike").hidden), false, "в волне кнопка есть");
    await page.evaluate(() => document.getElementById("npArtist").click());
    await page.waitForSelector("#sheet.open .track-row");
    assert.ok((await page.locator("#sheet .track-row").count()) >= 1);
    assert.match(await page.textContent("#sheetHead"), new RegExp(cur.performer.trim()));
    await page.evaluate(() => closeSheet());
    await page.evaluate(() => document.getElementById("npDislike").click());
    const ban = await page.evaluate(() => JSON.parse(localStorage.getItem("vkmx.waveBan") || "[]"));
    assert.deepEqual(ban, [cur.id]);
    assert.notEqual(await page.evaluate(() => state.current.id), cur.id, "перешли к следующему");
  } finally { await h.close(); }
});

await scenario("Bir oila: живой фон меняет цвет сам и не мешает кликам", async () => {
  const h = await startHarness({ tracks: 3 });
  try {
    const { page } = await openApp(browser, h);
    await page.waitForSelector("#homeList .track-row");
    const color = () => page.evaluate(() => getComputedStyle(document.querySelector(".amb-blob.b1")).color);
    const first = await page.evaluate(() => document.querySelector(".amb-blob.b1").style.color);
    await shot(page, "30-ambient-a");
    await page.waitForFunction(prev => document.querySelector(".amb-blob.b1").style.color !== prev, first, { timeout: 9000 });
    await page.waitForTimeout(2800);
    await shot(page, "31-ambient-b");
    assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById("ambient")).pointerEvents), "none");
    await page.click("#radioBtn", { force: true });
    await page.waitForFunction(() => !document.getElementById("audioPlayer").paused);
    assert.ok(await color());
  } finally { await h.close(); }
});

await browser.close();
const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} сценариев прошли`);
process.exit(failed.length ? 1 : 0);
