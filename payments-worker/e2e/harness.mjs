// Запускает настоящий Worker + SQLite (node:sqlite) + статические файлы Mini App на одном локальном порту.
// Telegram подменён: треки «лежат» в памяти, WebApp-объект подставляется в браузер.
import http from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import worker from "../worker.js";
import { createD1 } from "../test/helpers/d1.js";
import { BOT_TOKEN, signedInitData, installFakeTelegram } from "../test/helpers/telegram.js";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json" };

// Короткий WAV (синус, моно, 8 кГц) — достаточно, чтобы Chromium его проиграл.
export function makeWav(seconds = 20, freq = 440) {
  const rate = 8000, samples = rate * seconds, data = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) data.writeInt16LE(Math.round(Math.sin(2 * Math.PI * freq * i / rate) * 8000), i * 2);
  const head = Buffer.alloc(44);
  head.write("RIFF", 0); head.writeUInt32LE(36 + data.length, 4); head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
  head.write("data", 36); head.writeUInt32LE(data.length, 40);
  return new Uint8Array(Buffer.concat([head, data]));
}

export async function startHarness({ extraEnv = {}, tracks = 3 } = {}) {
  const db = createD1();
  const contexts = new Set();
  const wav = makeWav();
  const files = new Map();
  const names = [["Believer", "Imagine Dragons"], ["Shape of You", "Ed Sheeran"], ["Yulduzlar", "Shahzoda"]];
  for (let i = 1; i <= tracks; i++) {
    const [title, performer] = names[(i - 1) % names.length];
    db.sqlite.prepare(
      "INSERT INTO tracks (file_unique_id, file_id, title, performer, duration, file_size, mime_type, search_text, added_at) VALUES (?, ?, ?, ?, 20, ?, 'audio/wav', ?, ?)"
    ).run(`u${i}`, `AUD${i}`, `${title}${i > 3 ? " " + i : ""}`, performer, wav.length, `${performer} ${title}`.toLowerCase(), 2_000_000 + i);
    files.set(`files/AUD${i}`, wav);
  }
  const tg = installFakeTelegram({ files, handler: async () => ({}) });
  const env = { DB: db, BOT_TOKEN, MINI_APP_URL: "http://localhost", ...extraEnv };

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host}`);
      if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/terms") || url.pathname === "/setup") {
        const body = ["GET", "HEAD"].includes(req.method) ? undefined : await new Promise(resolve => {
          const chunks = [];
          req.on("data", c => chunks.push(c)); req.on("end", () => resolve(Buffer.concat(chunks)));
        });
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
        const response = await worker.fetch(new Request(url, { method: req.method, headers, body }), env);
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(Buffer.from(await response.arrayBuffer()));
        return;
      }
      let path = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, "");
      if (path === "/" || path === "\\") path = "/index.html";
      const file = join(ROOT, path);
      if (!file.startsWith(ROOT) || !existsSync(file) || file.includes("payments-worker")) { res.writeHead(404).end("not found"); return; }
      res.writeHead(200, { "Content-Type": TYPES[extname(file)] || "application/octet-stream" });
      res.end(readFileSync(file));
    } catch (error) {
      res.writeHead(500).end(String(error));
    }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;

  return {
    db, env, origin, tg,
    trackContext(context) { contexts.add(context); },
    giveSubscription(userId, plan, days = 20) {
      db.sqlite.prepare("DELETE FROM subscriptions WHERE tg_user_id = ?").run(String(userId));
      db.sqlite.prepare(
        "INSERT INTO subscriptions (tg_user_id, plan, status, expires_at, auto_renew, subscription_charge_id, last_charge_id, updated_at) VALUES (?, ?, 'active', ?, 1, 'c1', 'c1', ?)"
      ).run(String(userId), plan, Math.floor(Date.now() / 1000) + days * 86_400, Math.floor(Date.now() / 1000));
    },
    async close() {
      await Promise.all([...contexts].map(context => context.close().catch(() => {})));
      tg.restore();
      await new Promise(resolve => server.close(resolve));
    },
  };
}

// Подставляет Telegram.WebApp в страницу до загрузки скриптов приложения.
export async function openApp(browser, harness, { user = { id: 777, first_name: "Test", language_code: "ru" }, context: existing, startParam = "", adsStub = false, ny = false, onboarded = true } = {}) {
  if (onboarded) harness.db.sqlite.prepare("INSERT OR IGNORE INTO user_prefs (tg_user_id, tags, onboarded, notify, updated_at) VALUES (?, '', 1, 1, 1)").run(String(user.id));
  const context = existing || await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, permissions: [] });
  harness.trackContext?.(context);
  const initData = await signedInitData(user);
  await context.route("https://telegram.org/**", route => route.fulfill({ contentType: "text/javascript", body: "" }));
  await context.addInitScript(({ initData, user, origin, startParam, adsStub, ny }) => {
    window.VKMX_API_URL = origin;
    window.VKMX_NY = ny;
    window.__popups = [];
    window.__invoices = [];
    window.__links = [];
    if (adsStub) window.CleanAds = { init() { return { show: () => Promise.resolve() }; }, banner({ placementId, container }) { window.__banner = placementId; container.innerHTML = "<div id=\"fakeBannerAd\" style=\"height:50px\"></div>"; } };
    if (adsStub) window.Adsgram = { init() { return { show: () => Promise.resolve({ done: true }) }; } };
    window.Telegram = { WebApp: {
      initData, initDataUnsafe: { user, start_param: startParam },
      openTelegramLink(url) { window.__links.push(url); },
      ready() {}, expand() {}, disableVerticalSwipes() { window.__swipesOff = true; }, checkHomeScreenStatus(cb) { cb(window.__a2hsStatus || "missed"); }, addToHomeScreen() { window.__a2hsAdded = true; }, setHeaderColor() {}, setBackgroundColor() {},
      HapticFeedback: { impactOccurred() {} },
      BackButton: { show() {}, hide() {}, onClick() {} },
      showPopup(params, cb) { window.__popups.push(params); setTimeout(() => cb && cb("ok"), 0); },
      openInvoice(url, cb) { window.__invoices.push(url); setTimeout(() => cb("cancelled"), 0); },
    } };
  }, { initData, user, origin: harness.origin, startParam, adsStub, ny });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(String(error)));
  page.on("console", msg => { if (msg.type() === "error") errors.push(msg.text()); });
  await page.goto(`${harness.origin}/index.html`);
  return { page, context, errors };
}
