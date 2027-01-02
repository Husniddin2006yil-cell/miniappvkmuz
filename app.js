/*
VKMUSICX — клиент Telegram Mini App.
Музыкальная библиотека, избранное, плейлисты, офлайн-загрузки (PREMIUM), эффекты звука,
оплата Telegram Stars и три языка (ru / en / uz).
*/
"use strict";

// ---------------------------------------------------------------------------
// Настройки
// ---------------------------------------------------------------------------

const PAYMENTS_API_URL = (window.VKMX_API_URL || "https://vkmuzpremium-stars-payments.shamsiddinov07xz.workers.dev").replace(/\/$/, "");

// false — 8D и обычный бас бесплатны; true — только для платных тарифов.
const GATE_BASIC_EFFECTS = false;

const tg = window.Telegram?.WebApp || null;

// Ссылки для Telegram: бот и короткое имя Mini App (BotFather → /newapp). Можно переопределить через window.
const BOT_USERNAME = window.VKMX_BOT || "VkMuzicXbot";
const APP_SHORT = window.VKMX_APP || "VkMuzicX";

// Единая обложка по умолчанию — оригинальный рисунок (ночное небо, виниловая пластинка и эквалайзер).
const DEFAULT_COVER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1b1464"/><stop offset=".55" stop-color="#5b2fd6"/><stop offset="1" stop-color="#12c2a1"/></linearGradient><radialGradient id="h" cx=".3" cy=".25" r=".7"><stop offset="0" stop-color="#fff" stop-opacity=".35"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient><radialGradient id="d" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#2a2a44"/><stop offset="1" stop-color="#0b0b18"/></radialGradient></defs><rect width="512" height="512" fill="url(#g)"/><rect width="512" height="512" fill="url(#h)"/><g fill="#fff" opacity=".7"><circle cx="70" cy="80" r="3"/><circle cx="440" cy="60" r="2.5"/><circle cx="120" cy="170" r="2"/><circle cx="470" cy="150" r="3"/><circle cx="60" cy="300" r="2"/></g><circle cx="256" cy="236" r="170" fill="url(#d)"/><g fill="none" stroke="#7d7dff" stroke-opacity=".35"><circle cx="256" cy="236" r="150"/><circle cx="256" cy="236" r="128"/><circle cx="256" cy="236" r="106"/><circle cx="256" cy="236" r="84"/></g><circle cx="256" cy="236" r="58" fill="#1ed7a0"/><circle cx="256" cy="236" r="58" fill="url(#h)"/><circle cx="256" cy="236" r="9" fill="#0b0b18"/><path d="M270 205v44a14 14 0 1 1-8-12.6V214l-30 7v34a14 14 0 1 1-8-12.6v-48z" fill="#0b0b18" opacity=".85" transform="translate(0 6) scale(.95) translate(12 8)"/><g fill="#fff" fill-opacity=".9"><rect x="96" y="428" width="22" height="40" rx="11"/><rect x="132" y="408" width="22" height="60" rx="11"/><rect x="168" y="388" width="22" height="80" rx="11"/><rect x="204" y="414" width="22" height="54" rx="11"/><rect x="240" y="376" width="22" height="92" rx="11"/><rect x="276" y="404" width="22" height="64" rx="11"/><rect x="312" y="392" width="22" height="76" rx="11"/><rect x="348" y="418" width="22" height="50" rx="11"/><rect x="384" y="434" width="22" height="34" rx="11"/></g></svg>`;
const DEFAULT_COVER_URI = `data:image/svg+xml;utf8,${encodeURIComponent(DEFAULT_COVER_SVG)}`;
document.documentElement.style.setProperty("--default-cover", `url("${DEFAULT_COVER_URI}")`);
const I18N = window.I18N;
const t = (key, vars) => I18N.t(key, vars);

if (tg) {
    try {
        tg.ready();
        tg.expand();
        // Свайп вниз по списку не должен сворачивать/закрывать мини-приложение (закрыть можно за шапку или кнопкой).
        tg.disableVerticalSwipes?.();
        tg.setHeaderColor?.("#121212");
        tg.setBackgroundColor?.("#121212");
    } catch { /* старые версии Telegram */ }
}

const $ = id => document.getElementById(id);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

// ---------------------------------------------------------------------------
// Утилиты
// ---------------------------------------------------------------------------

const store = {
    get(key, fallback = null) {
        try {
            const raw = localStorage.getItem(key);
            return raw === null ? fallback : JSON.parse(raw);
        } catch { return fallback; }
    },
    set(key, value) {
        try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* недоступно */ }
    },
    raw(key) {
        try { return localStorage.getItem(key); } catch { return null; }
    },
    setRaw(key, value) {
        try { localStorage.setItem(key, value); } catch { /* недоступно */ }
    }
};

function haptic(kind = "light") {
    try { tg?.HapticFeedback?.impactOccurred?.(kind); } catch { /* нет поддержки */ }
}

function formatTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
    const total = Math.floor(seconds);
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function formatSize(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
    return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function icon(name, className = "ico") {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", className);
    const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    use.setAttribute("href", `#i-${name}`);
    svg.appendChild(use);
    return svg;
}

function setIcon(button, name) {
    const use = button.querySelector("use");
    if (use) use.setAttribute("href", `#i-${name}`);
}

let toastTimer = null;
function toast(message) {
    const box = $("toast");
    box.textContent = message;
    box.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { box.hidden = true; }, 2600);
}

function showMessage(title, text) {
    if (tg?.showPopup) {
        try {
            tg.showPopup({ title, message: text, buttons: [{ type: "ok" }] });
            return;
        } catch { /* падаем на alert */ }
    }
    alert(`${title}\n\n${text}`);
}

function confirmDialog(title, text, okText) {
    return new Promise(resolve => {
        if (tg?.showPopup) {
            try {
                tg.showPopup({
                    title,
                    message: text,
                    buttons: [
                        { id: "ok", type: "default", text: okText || t("common.ok") },
                        { id: "cancel", type: "cancel" }
                    ]
                }, id => resolve(id === "ok"));
                return;
            } catch { /* падаем на confirm */ }
        }
        resolve(confirm(`${title}\n\n${text}`));
    });
}

// ---------------------------------------------------------------------------
// Новогодняя заставка: картинка + мелодия «Jingle Bells» (народная мелодия, играет синтезатор прямо в приложении)
// ---------------------------------------------------------------------------

const NY_MELODY = [[76, 1], [76, 1], [76, 2], [76, 1], [76, 1], [76, 2], [76, 1], [79, 1], [72, 1.5], [74, 0.5], [76, 4],
    [77, 1], [77, 1], [77, 1.5], [77, 0.5], [77, 1], [76, 1], [76, 1], [76, 0.5], [76, 0.5], [76, 1], [74, 1], [74, 1], [76, 1], [74, 2], [79, 2]];
const NY_BEAT = 0.4;
let nyCtx = null;
let nyMaster = null;
let nyPlaying = false;
let nyTimer = 0;
const nyForced = () => window.VKMX_NY === true || new URLSearchParams(location.search).get("ny") === "1";

function nyActive(now = new Date()) {
    if (window.VKMX_NY === false) return false;
    if (nyForced()) return true;
    const month = now.getMonth() + 1;
    const day = now.getDate();
    return (month === 12 && day >= 20) || (month === 1 && day <= 14);
}

function nyBell(ctx, out, midi, when, length) {
    const freq = 440 * Math.pow(2, (midi - 69) / 12);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.exponentialRampToValueAtTime(0.3, when + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + Math.max(0.5, length * NY_BEAT * 1.6));
    gain.connect(out);
    for (const [mult, type, level] of [[1, "sine", 1], [2.76, "sine", 0.22], [2, "triangle", 0.3]]) {
        const osc = ctx.createOscillator();
        const part = ctx.createGain();
        part.gain.value = level;
        osc.type = type;
        osc.frequency.value = freq * mult;
        osc.connect(part);
        part.connect(gain);
        osc.start(when);
        osc.stop(when + length * NY_BEAT * 1.7 + 0.2);
    }
}

const NY_TOTAL_MS = 5600;

function nyStartMusic() {
    if (nyPlaying) return;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    try {
        nyCtx = nyCtx && nyCtx.state !== "closed" ? nyCtx : new Ctx();
        nyMaster = nyCtx.createGain();
        nyMaster.gain.value = 0.9;
        nyMaster.connect(nyCtx.destination);
        let at = nyCtx.currentTime + 0.1;
        for (const [midi, beats] of NY_MELODY) {
            nyBell(nyCtx, nyMaster, midi, at, beats);
            nyBell(nyCtx, nyMaster, midi - 12, at, beats);
            at += beats * NY_BEAT;
        }
        nyPlaying = true;
    } catch { /* звук недоступен — остаётся анимация */ }
}

// Пытаемся включить звук сразу; если WebView не разрешает — первое же касание экрана запускает мелодию.
function nyTryAutoplay() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    try { nyCtx = new Ctx(); } catch { return; }
    const start = () => { if (nyCtx && nyCtx.state === "running") nyStartMusic(); };
    nyCtx.resume?.().then(start).catch(() => {});
    start();
    const gesture = () => {
        for (const name of ["pointerdown", "touchstart", "keydown"]) document.removeEventListener(name, gesture, true);
        if (!nyPlaying && !$("nyIntro").hidden && nyCtx) nyCtx.resume?.().then(start).catch(() => {});
    };
    for (const name of ["pointerdown", "touchstart", "keydown"]) document.addEventListener(name, gesture, true);
}

function closeNewYear() {
    clearTimeout(nyTimer);
    const box = $("nyIntro");
    if (!box || box.hidden) return;
    try {
        if (nyMaster && nyCtx) {
            nyMaster.gain.setTargetAtTime(0.0001, nyCtx.currentTime, 0.2);
            const ctx = nyCtx;
            setTimeout(() => ctx.close?.().catch(() => {}), 1000);
        }
    } catch { /* ignore */ }
    nyPlaying = false;
    box.classList.add("leaving");
    setTimeout(() => { box.hidden = true; box.classList.remove("leaving"); }, 550);
}

function showNewYear() {
    const box = $("nyIntro");
    if (!box || !nyActive()) return;
    const now = new Date();
    $("nyTitle").textContent = t("ny.title");
    $("nyYear").textContent = String(now.getMonth() === 11 ? now.getFullYear() + 1 : now.getFullYear());
    box.hidden = false;
    $("nySkip").addEventListener("click", closeNewYear);
    nyTryAutoplay();
    nyTimer = setTimeout(closeNewYear, NY_TOTAL_MS);
}

// ---------------------------------------------------------------------------
// Язык
// ---------------------------------------------------------------------------

function detectLang() {
    const saved = store.raw("vkmx.lang");
    if (saved && I18N.LANGS.includes(saved)) return saved;
    const code = tg?.initDataUnsafe?.user?.language_code;
    return code ? I18N.normalize(code) : "ru";
}

let lang = detectLang();

function applyLanguage() {
    I18N.setLang(lang);
    document.documentElement.lang = lang;
    I18N.apply(document);
    $("langLabel").textContent = I18N.LANG_SHORT[lang] || lang.toUpperCase();
    renderLangOptions();
    renderGreeting();
    renderProfile();
    if (typeof renderYearEntry === "function") renderYearEntry();
    renderCurrentTrackInfo();
    renderPlayerNote();
    renderRequestBox();
    refreshOpenLists();
}

async function changeLanguage(next) {
    if (!I18N.LANGS.includes(next) || next === lang) return;
    lang = next;
    store.setRaw("vkmx.lang", lang);
    applyLanguage();
    if (tg?.initData && state.online) {
        try { await api("/api/settings", { lang }); } catch { /* язык уже сохранён локально */ }
    }
}

function renderLangOptions() {
    const box = $("langOptions");
    box.replaceChildren();
    for (const code of I18N.LANGS) {
        const button = el("button", `lang-option${code === lang ? " active" : ""}`, I18N.LANG_NAMES[code]);
        button.type = "button";
        button.addEventListener("click", () => changeLanguage(code));
        box.appendChild(button);
    }
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

class ApiError extends Error {
    constructor(message, status, code) {
        super(message);
        this.status = status;
        this.code = code;
    }
}

async function api(path, payload = {}) {
    if (!tg?.initData) throw new ApiError(t("search.tg"), 401, "no_telegram");
    let response;
    try {
        response = await fetch(`${PAYMENTS_API_URL}${path}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...payload, initData: tg.initData, lang })
        });
    } catch {
        state.online = navigator.onLine;
        throw new ApiError(t("err.network"), 0, "network");
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new ApiError(data.error || t("err.generic"), response.status, data.code || "error");
    return data;
}

// ---------------------------------------------------------------------------
// Состояние
// ---------------------------------------------------------------------------

const state = {
    online: navigator.onLine,
    me: store.get("vkmx.me"),
    favIds: new Set(),
    favTracks: [],
    playlists: null,
    openPlaylist: null,
    homeTracks: [],
    homeOffset: 0,
    homeHasMore: false,
    homeLoading: false,
    searchTracks: [],
    view: "home",
    segment: "favorites",
    queue: [],
    queueIndex: -1,
    current: null,
    shuffle: false,
    repeat: "off",
    playToken: 0,
    localObjectUrl: null,
    isLocalFile: false
};

const FREE_LIMITS = { dailyRequests: 3, favorites: 20 };

function plan() {
    if (!state.me) return "free";
    // Платный срок или бонусные дни: если оба истекли — обычный режим (даже если приложение открыто давно).
    const until = Math.max(state.me.expiresAt || 0, state.me.bonusUntil || 0);
    if (state.me.plan && state.me.plan !== "free" && until && until * 1000 < Date.now()) return "free";
    return state.me.plan || "free";
}

const isPremium = () => plan() === "premium";

function limits() {
    return state.me?.limits || { ...FREE_LIMITS };
}

function setMe(me) {
    state.me = me;
    store.set("vkmx.me", me);
    if (me.lang && I18N.LANGS.includes(me.lang) && !store.raw("vkmx.lang")) {
        lang = me.lang;
        store.setRaw("vkmx.lang", lang);
        applyLanguage();
    }
    renderProfile();
    renderRequestBox();
    updatePremiumLocks();
    renderGrowthFromMe();
    renderFamilyDot();
    if (state.view === "home") renderCleanBanner();
    if (state.view === "library") refreshLibrary();
}

async function loadMe() {
    if (!tg?.initData || !state.online) return;
    try {
        setMe(await api("/api/me"));
    } catch { /* офлайн или сеть — остаёмся на сохранённых данных */ }
}

// ---------------------------------------------------------------------------
// Приветствие и профиль
// ---------------------------------------------------------------------------

function userName() {
    const user = tg?.initDataUnsafe?.user;
    return user?.first_name || user?.username || "";
}

function renderGreeting() {
    const hour = new Date().getHours();
    const key = hour < 5 ? "greet.night" : hour < 12 ? "greet.morning" : hour < 18 ? "greet.day" : "greet.evening";
    const name = userName();
    $("greeting").textContent = name ? `${t(key)}, ${name}` : t(key);
    const initial = (name || "♫").trim().charAt(0).toUpperCase() || "♫";
    $("profileBtn").textContent = initial;
    $("userAvatar").textContent = initial;
}

function renderProfile() {
    const name = userName();
    $("userName").textContent = name || t("user.default");

    const status = $("userStatus");
    const usage = $("userUsage");
    const cancel = $("cancelSubscriptionBtn");
    const me = state.me;

    if (me && plan() !== "free") {
        status.textContent = t("status.active", {
            plan: plan().toUpperCase(),
            date: me.expiresAt ? I18N.formatDate(me.expiresAt, lang) : ""
        });
        usage.textContent = t("usage.unlimited");
        if (!me.active && me.bonusUntil) {
            status.textContent = t("bonus.until", { date: I18N.formatDate(me.bonusUntil, lang) });
        } else if (me.bonusUntil) {
            usage.textContent = `${t("usage.unlimited")} · ${t("bonus.until", { date: I18N.formatDate(me.bonusUntil, lang) })}`;
        }
        cancel.hidden = !me.autoRenew;
    } else {
        status.textContent = t("status.free");
        usage.textContent = t("usage.unlimited");
        cancel.hidden = true;
    }
}

// ---------------------------------------------------------------------------
// Навигация
// ---------------------------------------------------------------------------

$("footYear").textContent = String(new Date().getFullYear());

// Ошибки клиента: только счётчик (без текста и личных данных), максимум 5 за сеанс.
let clientErrors = 0;
function reportClientError() {
    if (clientErrors >= 5) return;
    clientErrors++;
    track("client_error");
}
window.addEventListener("error", event => { if (!event.target || event.target === window) reportClientError(); });
window.addEventListener("unhandledrejection", reportClientError);

function track(event, extra = {}) {
    if (!state.online || !tg?.initData) return;
    api("/api/track", { event, ...extra }).catch(() => {});
}

// ---------------------------------------------------------------------------
// Вкусы: выбор жанров при первом входе (и позже во вкладке «Семья»)
// ---------------------------------------------------------------------------
let tasteState = { tags: [], onboarded: true, notify: true };
let tasteChoice = new Set();

async function loadPrefs() {
    if (!state.online || !tg?.initData) return tasteState;
    try { tasteState = await api("/api/prefs"); } catch { /* не критично */ }
    return tasteState;
}

function openTaste() {
    tasteChoice = new Set(tasteState.tags);
    const box = $("tasteChips");
    box.replaceChildren();
    for (const tag of DISC_TAGS) {
        const chip = el("button", `chip${tasteChoice.has(tag) ? " active" : ""}`, t(`tag.${tag}`));
        chip.type = "button";
        chip.addEventListener("click", () => {
            if (tasteChoice.has(tag)) tasteChoice.delete(tag);
            else if (tasteChoice.size < 6) tasteChoice.add(tag);
            chip.classList.toggle("active", tasteChoice.has(tag));
        });
        box.append(chip);
    }
    $("tasteView").hidden = false;
}

async function closeTaste(save) {
    $("tasteView").hidden = true;
    const tags = save ? [...tasteChoice] : tasteState.tags;
    track(save && tags.length ? "onboard_done" : "onboard_skip");
    try {
        tasteState = await api("/api/prefs", { set: true, tags, onboarded: true });
        for (const key of Object.keys(discLoaded)) delete discLoaded[key];
        if (state.view === "home") loadDiscover(true);
    } catch { /* не критично */ }
}

$("tasteDone").addEventListener("click", () => closeTaste(true));
$("tasteSkip").addEventListener("click", () => closeTaste(false));
$("tasteOpen").addEventListener("click", openTaste);
$("notifyToggle").addEventListener("change", async event => {
    const notify = event.target.checked;
    try { tasteState = await api("/api/prefs", { set: true, notify }); } catch { event.target.checked = !notify; }
});

// «На главный экран»: предлагаем после 3-го дня визитов, не чаще раза в 14 дней и не больше двух раз.
function maybeOfferHomeScreen() {
    if (!tg?.checkHomeScreenStatus || !tg?.addToHomeScreen) return;
    const today = new Date().toISOString().slice(0, 10);
    const days = store.get("vkmx.visitDays", []);
    if (!days.includes(today)) { days.push(today); store.set("vkmx.visitDays", days.slice(-10)); }
    const asked = store.get("vkmx.a2hs", { count: 0, last: 0 });
    if (days.length < 3 || asked.count >= 2 || Date.now() - asked.last < 14 * 86400000) return;
    try {
        tg.checkHomeScreenStatus(status => {
            if (status !== "missed") return;
            setTimeout(() => {
                if ($("tasteView").hidden === false) return;
                $("a2hsBar").hidden = false;
                store.set("vkmx.a2hs", { count: asked.count + 1, last: Date.now() });
                track("a2hs_shown");
            }, 6000);
        });
    } catch { /* не поддерживается */ }
}

$("a2hsAdd").addEventListener("click", () => { track("a2hs_click"); $("a2hsBar").hidden = true; try { tg.addToHomeScreen(); } catch { /* не поддерживается */ } });
$("a2hsClose").addEventListener("click", () => { $("a2hsBar").hidden = true; });

async function maybeOnboard() {
    const prefs = await loadPrefs();
    if (prefs.onboarded) return;
    // ждём, пока закончится новогодняя заставка
    const intro = $("nyIntro");
    for (let i = 0; i < 60 && intro && !intro.hidden; i++) await new Promise(r => setTimeout(r, 500));
    openTaste();
}

// вызывается после загрузки: сначала онбординг, потом, если он уже пройден, предложение для главного экрана
async function afterLoadPrompts() {
    await maybeOnboard();
    if (tasteState.onboarded) maybeOfferHomeScreen();
}

function showView(name) {
    state.view = name;
    for (const view of $$(".view")) view.classList.toggle("active", view.dataset.view === name);
    for (const button of $$(".nav-btn")) button.classList.toggle("active", button.dataset.go === name);
    window.scrollTo({ top: 0 });
    if (name === "library") refreshLibrary();
    if (name === "premium") { loadMe(); loadGrowth(); track("premium_view"); }
    if (name === "family") { loadPrefs().then(p => { $("notifyToggle").checked = p.notify; }); loadFamily(); loadGifts(); track("family_view"); }
    if (name === "home") { loadHome(); loadAdBanner(); }
    if (name === "admin") loadAdmin();
}

document.addEventListener("click", event => {
    const target = event.target.closest("[data-go]");
    if (!target) return;
    closeSheet();
    closeNowPlaying();
    showView(target.dataset.go);
});

function showSegment(name) {
    state.segment = name;
    for (const button of $$(".segment")) button.classList.toggle("active", button.dataset.seg === name);
    for (const panel of $$(".seg-panel")) panel.hidden = panel.id !== `seg-${name}`;
    refreshLibrary();
}

for (const button of $$(".segment")) {
    button.addEventListener("click", () => showSegment(button.dataset.seg));
}

// ---------------------------------------------------------------------------
// Отрисовка списков
// ---------------------------------------------------------------------------

// Цвет по треку: у каждого трека без обложки свой яркий градиент, а не одна общая картинка.
// ---------------------------------------------------------------------------
// Живой фон: палитра плавно меняется каждые ~5 секунд (спокойные, чистые оттенки)
// ---------------------------------------------------------------------------

const AMBIENT_PALETTES = [
    ["#23406e", "#2f5d9e", "#9cc3ff"],   // ночной синий
    ["#0f4a52", "#16808a", "#7cf0e2"],   // бирюза
    ["#35206b", "#6a43d6", "#c3a6ff"],   // фиолетовый
    ["#4a1738", "#b02e6b", "#ff9cc2"],   // роза
    ["#10432f", "#238f62", "#9af0bf"],   // изумруд
    ["#4a2c10", "#b8681f", "#ffd08a"],   // закат
];

(function startAmbient() {
    const root = $("ambient");
    if (!root) return;
    const blobs = root.querySelectorAll(".amb-blob");
    const wisps = root.querySelectorAll(".amb-wisp");
    let index = Math.floor(Math.random() * AMBIENT_PALETTES.length);
    let timer = null;
    const apply = () => {
        const [a, b, c] = AMBIENT_PALETTES[index];
        blobs[0].style.color = a; blobs[1].style.color = b; blobs[2].style.color = a;
        wisps[0].style.color = c; wisps[1].style.color = b;
        index = (index + 1 + Math.floor(Math.random() * (AMBIENT_PALETTES.length - 1))) % AMBIENT_PALETTES.length;
    };
    const run = () => { apply(); if (!matchMedia("(prefers-reduced-motion: reduce)").matches) timer = setInterval(apply, 5000); };
    document.addEventListener("visibilitychange", () => {
        clearInterval(timer); timer = null;
        if (!document.hidden) run();
    });
    run();
})();

function trackHue(track) {
    const text = `${track?.id ?? ""}${track?.title || ""}${track?.performer || ""}`;
    let hash = 0;
    for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
    return hash % 360;
}

function trackGradient(track) {
    const h = trackHue(track);
    return `linear-gradient(135deg, hsl(${h} 85% 58%), hsl(${(h + 45) % 360} 90% 46%))`;
}

function fillCover(container, track, extraClass) {
    container.replaceChildren();
    container.style.background = trackGradient(track);
    if (extraClass) container.classList.add(extraClass);
    const offlineMeta = Offline.get(track.id);
    if (offlineMeta?.hasCover && (!state.online || !track.coverUrl)) {
        Offline.coverUrl(track.id).then(url => {
            if (!url || !container.isConnected) return;
            const img = el("img");
            img.alt = "";
            img.src = url;
            container.prepend(img);
        });
    } else if (track.coverUrl && state.online) {
        const img = el("img");
        img.alt = "";
        img.loading = "lazy";
        img.src = track.coverUrl;
        img.addEventListener("error", () => img.remove());
        container.appendChild(img);
    }
    container.appendChild(icon("note"));
}

function isDownloaded(track) {
    return Offline.has(track.id);
}

function downloadsUnlocked() {
    return isPremium();
}

function renderTracks(list, tracks, { context, onMore, extraActions } = {}) {
    list.replaceChildren();
    tracks.forEach((track, index) => {
        const row = el("li", "track-row");
        row.dataset.id = String(track.id);

        const locked = !state.online && !(isDownloaded(track) && downloadsUnlocked());
        if (locked) row.classList.add("locked");

        const main = el("button", "track-main");
        main.type = "button";

        const cover = el("span", "track-cover");
        fillCover(cover, track);
        const eq = el("span", "eq");
        eq.append(el("i"), el("i"), el("i"));
        cover.appendChild(eq);

        const meta = el("span", "track-meta");
        meta.append(
            el("span", "track-title", track.title),
            el("span", "track-artist", track.external
                ? (track.copyrightNotice || `${track.performer || t("np.unknown_artist")} · ${track.license}`)
                : (track.performer || t("np.unknown_artist")))
        );
        if (track.source || (track.external && track.quality)) {
            meta.appendChild(el("span", "track-source", [track.source, track.quality].filter(Boolean).join(" · ")));
        }

        main.append(cover, meta);
        if (isDownloaded(track) && downloadsUnlocked()) {
            const badge = el("span", "track-badge");
            badge.title = t("dl.badge");
            badge.appendChild(icon("check"));
            main.appendChild(badge);
        }
        if (track.duration) main.appendChild(el("span", "track-duration", formatTime(track.duration)));

        main.addEventListener("click", () => playFromList(tracks, index, context));

        const more = el("button", "icon-btn");
        more.type = "button";
        more.setAttribute("aria-label", t("aria.more"));
        more.appendChild(icon("more"));
        more.addEventListener("click", () => (onMore || openTrackSheet)(track, { context, ...(extraActions || {}) }));

        row.append(main, more);
        list.appendChild(row);
    });
    markCurrentRows();
}

function markCurrentRows() {
    const audio = $("audioPlayer");
    for (const row of $$(".track-row")) {
        const current = state.current && row.dataset.id === String(state.current.id);
        row.classList.toggle("current", Boolean(current));
        row.classList.toggle("is-playing", Boolean(current) && !audio.paused);
    }
}

// ---------------------------------------------------------------------------
// Главная
// ---------------------------------------------------------------------------

let homeLoadedAt = 0;

// ---------------------------------------------------------------------------
// Подборки: для вас, топ недели, новинки, жанры и настроения
// ---------------------------------------------------------------------------

const DISC_TAGS = ["pop", "rock", "hiphop", "electronic", "classical", "folk", "jazz", "rnb", "chill", "party", "sad", "love", "workout", "focus"];
let discTab = "forYou";
let discTag = null;
let discSeq = 0;
const discLoaded = {};

async function loadDiscover(force = false) {
    if (!tg?.initData || !state.online) { $("discoverBlock").hidden = true; return; }
    $("discoverBlock").hidden = false;
    for (const button of $$("#discTabs [data-tab]")) button.classList.toggle("active", button.dataset.tab === discTab);
    const seq = ++discSeq;
    const status = $("discStatus");
    const list = $("discList");
    const tagsBox = $("discTags");
    tagsBox.hidden = discTab !== "genres";
    try {
        if (discTab === "genres") {
            const data = await api("/api/discover", { section: "genres" });
            if (seq !== discSeq) return;
            tagsBox.replaceChildren();
            for (const item of data.tags || []) {
                const chip = el("button", `chip${discTag === item.tag ? " active" : ""}`, `${t(`tag.${item.tag}`)} · ${item.count}`);
                chip.type = "button";
                chip.addEventListener("click", () => { discTag = item.tag; loadDiscover(true); });
                tagsBox.append(chip);
            }
            if (!discTag) {
                list.replaceChildren();
                status.textContent = (data.tags || []).length ? t("disc.pick_genre") : t("disc.no_genres");
                return;
            }
        }
        const key = discTab === "genres" ? `tag:${discTag}` : discTab;
        const cached = discLoaded[key];
        let data = cached && !force && Date.now() - cached.at < 60_000 ? cached.data : null;
        if (!data) {
            status.textContent = t("search.loading");
            data = await api("/api/discover", discTab === "genres" ? { section: "tag", tag: discTag } : { section: discTab });
            discLoaded[key] = { at: Date.now(), data };
        }
        if (seq !== discSeq) return;
        const tracks = data.tracks || [];
        status.textContent = !tracks.length ? t("disc.empty") : (discTab === "forYou" && data.personal === false ? t("disc.cold") : "");
        renderTracks(list, tracks, { context: `disc-${key}` });
    } catch (error) {
        if (seq === discSeq) status.textContent = error.message;
    }
}

for (const button of $$("#discTabs [data-tab]")) {
    button.addEventListener("click", () => { discTab = button.dataset.tab; loadDiscover(); });
}

async function editTrackTags(track) {
    try {
        const current = (await api("/api/admin/tags", { trackId: track.id, get: true })).tags || [];
        const answer = window.prompt(t("admin.tags.prompt", { list: DISC_TAGS.join(", ") }), current.join(", "));
        if (answer === null) return;
        const tags = answer.split(/[\s,]+/).map(x => x.trim().toLowerCase()).filter(Boolean);
        await api("/api/admin/tags", { trackId: track.id, tags });
        for (const key of Object.keys(discLoaded)) delete discLoaded[key];
        toast(t("admin.tags.saved"));
    } catch (error) {
        toast(error.message);
    }
}

// ---------------------------------------------------------------------------
// v9: очередь, ссылка на плейлист, итоги месяца, правки админа
// ---------------------------------------------------------------------------

function queueNext(track) {
    if (!isPremium()) { openUpsellSheet("up.title.premium", t("up.text.premium")); return; }
    if (!state.queue.length || !state.current) {
        playFromList([track], 0, "queue");
        return;
    }
    state.queue = state.queue.filter((item, index) => index <= state.queueIndex || item.id !== track.id);
    state.queue.splice(state.queueIndex + 1, 0, track);
    toast(t("q.added"));
}

const playlistLink = code => `https://t.me/${BOT_USERNAME}?startapp=${code}`;

$("plShare").addEventListener("click", async () => {
    if (!state.openPlaylist) return;
    if (!isPremium()) { openUpsellSheet("up.title.premium", t("up.text.premium")); return; }
    try {
        const { code } = await api("/api/playlist/share", { id: state.openPlaylist.id });
        openTelegramShare(playlistLink(code), t("pl.share.text", { name: state.openPlaylist.name }));
    } catch (error) {
        toast(error.message);
    }
});

async function openSharedPlaylist(code) {
    try {
        const data = await api("/api/playlist/shared", { code });
        const tracks = data.tracks || [];
        const body = [];
        if (!tracks.length) body.push(el("div", "sheet-text", t("shared.empty")));
        else {
            const play = el("button", "primary-btn", t("shared.play"));
            play.type = "button";
            play.addEventListener("click", () => { closeSheet(); playFromList(tracks, 0, "shared"); openNowPlaying(); });
            body.push(play);
            const list = el("ul", "track-list");
            renderTracks(list, tracks, { context: "shared" });
            body.push(list);
        }
        openSheet({ head: sheetHead(data.playlist.name, t("shared.title")), body });
    } catch {
        toast(t("shared.notfound"));
    }
}

async function loadRecap() {
    const card = $("recapCard");
    const grid = $("recapGrid");
    card.hidden = !tg?.initData;
    grid.replaceChildren();
    if (!tg?.initData) return;
    if (!isPremium()) {
        grid.append(el("div", "growth-text", t("recap.locked")));
        return;
    }
    if (!state.online) return;
    try {
        const r = await api("/api/recap");
        if (!r.plays) { grid.append(el("div", "growth-text", t("recap.empty"))); return; }
        grid.append(
            statTile(t("stats.plays"), String(r.plays)),
            statTile(t("stats.time"), formatListening(r.seconds)),
            statTile(t("recap.tracks"), r.topTracks.map((x, i) => `${i + 1}. ${x.title}`).join("\n") || "—"),
            statTile(t("recap.artists"), r.topArtists.map((x, i) => `${i + 1}. ${x.name}`).join("\n") || "—")
        );
        for (const tile of grid.querySelectorAll(".stat-value")) tile.style.whiteSpace = "pre-line";
    } catch { /* не критично */ }
}

async function adminEditTrack(track) {
    try {
        const { track: info } = await api("/api/admin/track", { trackId: track.id, action: "get" });
        const title = el("input", "sheet-input");
        title.type = "text"; title.maxLength = 200; title.value = info.title; title.placeholder = t("admin.track.title");
        const performer = el("input", "sheet-input");
        performer.type = "text"; performer.maxLength = 200; performer.value = info.performer; performer.placeholder = t("admin.track.performer");
        const actions = el("div", "sheet-actions");
        const save = el("button", "primary-btn", t("admin.track.save"));
        const toggle = el("button", `ghost-btn${info.hidden ? "" : " danger"}`, t(info.hidden ? "admin.track.show" : "admin.track.hide"));
        const cancel = el("button", "ghost-btn", t("act.cancel"));
        for (const b of [save, toggle, cancel]) b.type = "button";
        save.addEventListener("click", async () => {
            try {
                await api("/api/admin/track", { trackId: track.id, action: "update", title: title.value, performer: performer.value });
                closeSheet(); toast(t("admin.track.saved"));
            } catch (error) { toast(error.message); }
        });
        toggle.addEventListener("click", async () => {
            try {
                await api("/api/admin/track", { trackId: track.id, action: info.hidden ? "show" : "hide" });
                closeSheet(); toast(t(info.hidden ? "admin.track.shown" : "admin.track.hidden"));
                for (const key of Object.keys(discLoaded)) delete discLoaded[key];
            } catch (error) { toast(error.message); }
        });
        cancel.addEventListener("click", closeSheet);
        actions.append(save, toggle, cancel);
        openSheet({ head: sheetHead(t("admin.track.edit")), body: [title, performer, actions] });
    } catch (error) {
        toast(error.message);
    }
}

function renderAdminRequests(list) {
    const box = $("adminRequests");
    box.replaceChildren();
    if (!list.length) { box.append(el("div", "growth-text", t("admin.none"))); return; }
    for (const r of list) {
        const row = el("div", "admin-row");
        row.append(el("span", "admin-name", r.query), el("span", "admin-meta", t("admin.req.users", { n: r.users })));
        box.append(row);
    }
}

function renderAdminPayments(list) {
    const box = $("adminPayments");
    box.replaceChildren();
    if (!list.length) { box.append(el("div", "growth-text", t("admin.none"))); return; }
    for (const p of list) {
        const row = el("div", "admin-row");
        row.append(
            el("span", "admin-name", `${p.name || p.username || p.userId} · ${p.kind}`),
            el("span", "admin-meta", `⭐ ${p.amount} · ${I18N.formatDate(p.at, lang)}`)
        );
        box.append(row);
    }
}

$("addTrackBtn").addEventListener("click", () => {
    const url = `https://t.me/${BOT_USERNAME}`;
    if (tg?.openTelegramLink) tg.openTelegramLink(url); else window.open(url, "_blank");
});

$("grantBtn").addEventListener("click", async () => {
    try {
        const r = await api("/api/admin/grant", { userId: $("grantId").value.trim(), days: Number($("grantDays").value) });
        toast(t("admin.grant.done", { date: I18N.formatDate(r.until, lang) }));
        $("grantId").value = "";
        loadAdmin();
    } catch (error) {
        toast(error.message);
    }
});

// ---------------------------------------------------------------------------
// Радио семьи: одна кнопка — персональная подборка играет сама
// ---------------------------------------------------------------------------

function shuffled(list) {
    const copy = list.slice();
    for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
}

// ---------------------------------------------------------------------------
// Волна семьи: радио не заканчивается и учится на пропусках, дослушиваниях и лайках (по исполнителям)
// ---------------------------------------------------------------------------
const WAVE_KEY = "vkmx.wave";
const wave = { scores: store.get(WAVE_KEY, {}), banned: new Set(store.get("vkmx.waveBan", [])), refilling: false };

// «Не нравится»: трек больше не попадает в волну, исполнитель реже
function dislikeTrack(track) {
    if (!track) return;
    wave.banned.add(track.id);
    store.set("vkmx.waveBan", [...wave.banned].slice(-300));
    waveSignal(track, -2);
    toast(t("wave.disliked"));
    if (state.current?.id === track.id && state.context === "radio") nextTrack(true);
}

// Страница исполнителя: все его треки в шторке
async function openArtist(name) {
    const artist = String(name || "").trim();
    if (!artist || !state.online || !tg?.initData) return;
    const list = el("ul", "track-list");
    const body = el("div");
    body.append(el("div", "sheet-sub", t("artist.loading")), list);
    openSheet({ head: sheetHead(artist, ""), body });
    try {
        const data = await api("/api/discover", { section: "artist", name: artist });
        const tracks = data.tracks || [];
        body.replaceChildren();
        if (!tracks.length) { body.append(el("div", "sheet-sub", t("artist.empty"))); return; }
        const play = el("button", "primary-btn small", t("artist.playAll"));
        play.type = "button";
        play.addEventListener("click", () => { closeSheet(); playFromList(tracks, 0, "artist"); });
        body.append(el("div", "sheet-sub", t("artist.count", { n: tracks.length })), play, list);
        renderTracks(list, tracks, { context: "artist" });
    } catch (error) {
        body.replaceChildren(el("div", "sheet-sub", error.message || t("artist.empty")));
    }
}
const waveArtist = track => String(track?.performer || "").trim().toLowerCase().slice(0, 60);
const waveScore = track => wave.scores[waveArtist(track)] || 0;

function waveSignal(track, delta) {
    const key = waveArtist(track);
    if (!key) return;
    wave.scores[key] = Math.max(-3, Math.min(3, (wave.scores[key] || 0) + delta));
    const keys = Object.keys(wave.scores);
    if (keys.length > 200) delete wave.scores[keys[0]];
    store.set(WAVE_KEY, wave.scores);
}

// Грубое определение языка по названию и исполнителю: uz (узбекский), ru, en. Пусто, если не понять.
function trackLang(track) {
    const text = `${track?.title || ""} ${track?.performer || ""}`.toLowerCase();
    if (/[ўқғҳ]/.test(text)) return "uz";
    if (/[а-яё]/.test(text)) return "ru";
    if (/[a-z]/.test(text)) {
        if (/[og][’'`ʻʼ‘]/.test(text) || /\b(sevgi|qalb|yurak|jon|dunyo|bola|ona|oshiq|mening|sening|sensiz|menga|senga|yor|ishq|kuy|yaxshi|baxt|onam|qo.shiq|ko.z)\w*/.test(text)) return "uz";
        return "en";
    }
    return "";
}

async function waveRefill() {
    if (wave.refilling || !tg?.initData || !state.online) return;
    wave.refilling = true;
    try {
        const taste = (tasteState.tags || []).slice().sort(() => Math.random() - 0.5).slice(0, 2);
        // последние прослушанные: по ним ищем похожие; язык берём по большинству
        const recent = state.queue.slice(Math.max(0, state.queueIndex - 3), state.queueIndex + 1).filter(x => x && !x.external);
        const langs = recent.map(trackLang).filter(Boolean);
        const lang = ["uz", "ru", "en"].map(code => [code, langs.filter(x => x === code).length]).sort((a, b) => b[1] - a[1])[0];
        const wantLang = lang && lang[1] >= 2 ? lang[0] : "";
        const calls = [
            ...(recent.length ? [{ section: "similar", trackIds: recent.map(x => x.id) }] : []),
            { section: "forYou" }, { section: "top" }, ...taste.map(tag => ({ section: "tag", tag }))
        ];
        const batches = await Promise.all(calls.map(body => api("/api/discover", body).catch(() => ({ tracks: [] }))));
        const queued = new Set(state.queue.map(x => x.id));
        const fresh = [];
        batches.forEach((batch, batchIndex) => {
            const isSimilar = recent.length > 0 && batchIndex === 0;
            for (const track of batch.tracks || []) {
                if (track.external || queued.has(track.id) || wave.banned.has(track.id) || waveScore(track) <= -2) continue;
                queued.add(track.id);
                track._waveBonus = (isSimilar ? 1.5 : 0) + (wantLang && trackLang(track) === wantLang ? 2 : 0);
                fresh.push(track);
            }
        });
        // похожие по тегам, того же языка и любимые исполнители выше, но порядок остаётся живым
        const rank = track => waveScore(track) + (track._waveBonus || 0);
        fresh.sort((a, b) => (rank(b) - rank(a)) + (Math.random() - 0.5) * 2);
        if (state.context === "radio") state.queue.push(...fresh.slice(0, 20));
    } catch { /* не критично */ } finally {
        wave.refilling = false;
    }
}

async function startRadio(section = "forYou", tag = "") {
    const button = $("radioBtn");
    const hint = $("radioHint");
    if (button.getAttribute("aria-busy") === "true") return;
    button.setAttribute("aria-busy", "true");
    hint.textContent = t("radio.loading");
    try {
        let tracks = [];
        if (tg?.initData && state.online) {
            const first = await api("/api/discover", tag ? { section: "tag", tag } : { section });
            tracks = first.tracks || [];
            if (!tag && tracks.length < 8) {
                const extra = await api("/api/discover", { section: "top" }).catch(() => ({ tracks: [] }));
                const seen = new Set(tracks.map(x => x.id));
                tracks = tracks.concat((extra.tracks || []).filter(x => !seen.has(x.id)));
            }
        }
        if (!tracks.length) tracks = state.homeTracks.slice();
        tracks = tracks.filter(x => !x.external);
        if (!tracks.length) { hint.textContent = t("radio.empty"); return; }
        const head = tracks.slice(0, 3);
        const queue = head.concat(shuffled(tracks.slice(3)));
        playFromList(queue, 0, "radio");
    } catch (error) {
        hint.textContent = error.message || t("radio.empty");
    } finally {
        button.removeAttribute("aria-busy");
    }
}

function updateRadioOrb(playing = !audio.paused && !audio.ended && Boolean(audio.getAttribute("src"))) {
    const orb = $("radioBtn");
    if (!orb) return;
    const mine = state.context === "radio" && Boolean(state.current);
    orb.classList.toggle("is-playing", mine && playing);
    if (mine) $("radioHint").textContent = t(playing ? "radio.playing" : "radio.paused");
    else if (!orb.hasAttribute("aria-busy")) $("radioHint").textContent = t("radio.hint");
}

// Первое нажатие запускает радио; пока оно играет, нажатие ставит на паузу и продолжает.
$("radioBtn").addEventListener("click", () => {
    if (state.context === "radio" && state.current) togglePlay();
    else startRadio();
});

// Режимы радио по времени суток: каждый берёт треки с подходящими тегами, а если их мало — запасной раздел.
const RADIO_MODES = {
    morning: { icon: "🌅", hue: 38, tags: ["chill", "pop", "folk", "focus"], fallback: "new" },
    road: { icon: "🚗", hue: 175, tags: ["party", "pop", "hiphop", "rock", "workout", "electronic"], fallback: "top" },
    evening: { icon: "🌙", hue: 255, tags: ["chill", "love", "sad", "jazz", "classical", "rnb"], fallback: "forYou" }
};

function currentRadioMode(date = new Date()) {
    const hour = date.getHours();
    if (hour >= 5 && hour < 12) return "morning";
    if (hour >= 12 && hour < 19) return "road";
    return "evening";
}

async function startRadioMode(mode) {
    const config = RADIO_MODES[mode];
    if (!config) return startRadio();
    const button = $("radioBtn");
    const hint = $("radioHint");
    if (button.getAttribute("aria-busy") === "true") return;
    button.setAttribute("aria-busy", "true");
    hint.textContent = t("radio.loading");
    try {
        let tracks = [];
        if (tg?.initData && state.online) {
            const genres = await api("/api/discover", { section: "genres" }).catch(() => ({ tags: [] }));
            const have = new Set((genres.tags || []).filter(item => item.count > 0).map(item => item.tag));
            const picked = config.tags.filter(tag => have.has(tag)).slice(0, 3);
            const batches = await Promise.all(picked.map(tag => api("/api/discover", { section: "tag", tag }).catch(() => ({ tracks: [] }))));
            const seen = new Set();
            for (const batch of batches) {
                for (const track of batch.tracks || []) {
                    if (!seen.has(track.id)) { seen.add(track.id); tracks.push(track); }
                }
            }
            if (tracks.length < 12) {
                const extra = await api("/api/discover", { section: config.fallback }).catch(() => ({ tracks: [] }));
                for (const track of extra.tracks || []) {
                    if (!seen.has(track.id)) { seen.add(track.id); tracks.push(track); }
                }
            }
        }
        if (!tracks.length) tracks = state.homeTracks.slice();
        tracks = tracks.filter(x => !x.external);
        if (!tracks.length) { hint.textContent = t("radio.empty"); return; }
        playFromList(shuffled(tracks), 0, "radio");
    } catch (error) {
        hint.textContent = error.message || t("radio.empty");
    } finally {
        button.removeAttribute("aria-busy");
    }
}

const MOOD_HUES = { chill: 190, party: 320, sad: 230, love: 345, workout: 18, focus: 150, pop: 285, rock: 5, hiphop: 45, electronic: 200, classical: 40, folk: 100, jazz: 260, rnb: 330 };

async function loadMoods() {
    const row = $("moodRow");
    row.replaceChildren();
    const add = (label, hue, handler) => {
        const chip = el("button", "mood", label);
        chip.type = "button";
        chip.style.setProperty("--h", String(hue));
        chip.addEventListener("click", handler);
        row.append(chip);
    };
    const suggested = currentRadioMode();
    for (const [mode, config] of Object.entries(RADIO_MODES)) {
        add(`${config.icon} ${t(`radio.mode.${mode}`)}`, config.hue, () => startRadioMode(mode));
        if (mode === suggested) row.lastChild.classList.add("suggested");
    }
    add(t("mood.top"), 28, () => startRadio("top"));
    add(t("mood.new"), 160, () => startRadio("new"));
    if (!tg?.initData || !state.online) return;
    try {
        const data = await api("/api/discover", { section: "genres" });
        for (const item of data.tags || []) {
            if (item.count > 0) add(t(`tag.${item.tag}`), MOOD_HUES[item.tag] ?? 270, () => startRadio("tag", item.tag));
        }
    } catch { /* остаются «Топ» и «Новинки» */ }
}

async function loadHome({ append = false } = {}) {
    if (!append) loadMoods();
    loadDiscover();
    renderRecent();
    renderResume();
    const status = $("homeStatus");
    const moreButton = $("homeMore");
    if (!tg?.initData) {
        status.textContent = t("search.tg");
        return;
    }
    if (!state.online) {
        status.textContent = t("net.offline");
        return;
    }
    if (state.homeLoading || (append && !state.homeHasMore)) return;
    if (!append && state.homeTracks.length && Date.now() - homeLoadedAt < 30_000) {
        moreButton.hidden = !state.homeHasMore;
        return;
    }
    state.homeLoading = true;
    moreButton.disabled = append;
    status.textContent = t("search.loading");
    try {
        const data = await api("/api/search", { query: "", offset: append ? state.homeOffset : 0 });
        const page = data.tracks || [];
        state.homeTracks = append ? [...state.homeTracks, ...page] : page;
        state.homeOffset = Number(data.nextOffset) || state.homeTracks.length;
        state.homeHasMore = Boolean(data.hasMore);
        if (!append) homeLoadedAt = Date.now();
        status.textContent = state.homeTracks.length ? "" : t("home.empty");
        renderTracks($("homeList"), state.homeTracks, { context: "home" });
        moreButton.hidden = !state.homeHasMore;
    } catch (error) {
        status.textContent = error.message;
    } finally {
        state.homeLoading = false;
        moreButton.disabled = false;
    }
}

function getRecent() {
    const list = store.get("vkmx.recent", []);
    return Array.isArray(list) ? list : [];
}

function pushRecent(track) {
    if (!track?.id) return;
    const entry = { id: track.id, title: track.title, performer: track.performer || "", duration: track.duration || 0, coverUrl: track.coverUrl || null };
    const list = [entry, ...getRecent().filter(item => item.id !== track.id)].slice(0, 12);
    store.set("vkmx.recent", list);
}

async function renderRecent() {
    const stored = getRecent();
    const block = $("recentBlock");
    const shelf = $("recentShelf");
    block.hidden = stored.length === 0;
    shelf.replaceChildren();
    if (!stored.length) return;

    let tracks = stored;
    if (state.online && tg?.initData) {
        // Свежие подписанные ссылки на обложки.
        try {
            const data = await api("/api/tracks", { ids: stored.map(item => item.id) });
            if (data.tracks?.length) tracks = data.tracks;
        } catch { /* используем сохранённые */ }
    }

    shelf.replaceChildren();
    tracks.forEach((track, index) => {
        const card = el("button", "shelf-card");
        card.type = "button";
        const cover = el("span", "track-cover");
        fillCover(cover, track);
        card.append(
            cover,
            el("span", "track-title", track.title),
            el("span", "track-artist", track.performer || t("np.unknown_artist"))
        );
        card.addEventListener("click", () => playFromList(tracks, index, "recent"));
        shelf.appendChild(card);
    });
}

function renderResume() {
    const card = $("resumeCard");
    const saved = store.get("vkmx.resume");
    if (!saved?.track?.id) {
        card.hidden = true;
        return;
    }
    card.hidden = false;
    fillCover($("resumeCover"), saved.track);
    $("resumeTitle").textContent = saved.track.title;
    $("resumeArtist").textContent = saved.track.performer || t("np.unknown_artist");
    const duration = saved.track.duration || 0;
    $("resumeBar").style.width = duration ? `${Math.min(100, (saved.position / duration) * 100)}%` : "0%";
}

$("resumeCard").addEventListener("click", () => {
    const saved = store.get("vkmx.resume");
    if (!saved?.track) return;
    playTrackList([saved.track], 0, "resume", saved.position || 0);
    openNowPlaying();
});

// ---------------------------------------------------------------------------
// Поиск и запрос трека
// ---------------------------------------------------------------------------

let searchSeq = 0;
let searchTimer = null;
let lastQuery = "";

async function runSearch(query) {
    const seq = ++searchSeq;
    const status = $("searchStatus");
    const list = $("searchList");
    const clean = query.trim();
    lastQuery = clean;
    resetArchive(clean);
    resetYouTube();

    if (!clean) {
        list.replaceChildren();
        $("searchTitle").textContent = "";
        status.textContent = t("search.hint");
        renderRequestBox();
        return;
    }

    if (!tg?.initData) {
        status.textContent = t("search.tg");
        return;
    }
    if (!state.online) {
        status.textContent = t("net.offline");
        return;
    }

    status.textContent = t("search.loading");
    try {
        const data = await api("/api/search", { query: clean });
        if (seq !== searchSeq) return;
        state.searchTracks = data.tracks || [];
        $("searchTitle").textContent = state.searchTracks.length ? t("search.results") : "";
        status.textContent = state.searchTracks.length ? "" : t("search.none");
        renderTracks(list, state.searchTracks, { context: "search" });
        renderRequestBox(state.searchTracks.length === 0);
        if (!state.searchTracks.length) track("search_miss", { query: clean });
    } catch (error) {
        if (seq !== searchSeq) return;
        list.replaceChildren();
        status.textContent = error.message || t("search.failed");
    }
}

// Legacy Archive handlers remain for compatibility; the source is excluded from the current main search.
let iaSeq = 0;

function resetArchive(query) {
    iaSeq++;
    state.iaTracks = [];
    $("iaList").replaceChildren();
    $("iaStatus").textContent = "";
    $("iaBtn").disabled = false;
    $("iaBlock").hidden = true;
}

async function searchArchive() {
    const query = lastQuery;
    const seq = ++iaSeq;
    const status = $("iaStatus");
    status.textContent = t("ia.loading");
    $("iaBtn").disabled = true;
    try {
        const data = await api("/api/ia/search", { query });
        if (seq !== iaSeq) return;
        state.iaTracks = (data.tracks || []).map(track => ({
            id: `ia:${track.key}`,
            external: true,
            source: "Internet Archive",
            sourceKey: "ia",
            quality: track.quality || "MP3",
            upstreamUrl: track.streamUrl,
            title: track.title,
            performer: track.performer,
            duration: track.duration,
            license: track.license,
            pageUrl: track.pageUrl,
            streamUrl: track.streamUrl,
            coverUrl: null
        }));
        status.textContent = state.iaTracks.length ? "" : t("ia.none");
        renderTracks($("iaList"), state.iaTracks, { context: "archive" });
    } catch (error) {
        if (seq === iaSeq) status.textContent = error.message || t("ia.failed");
    } finally {
        if (seq === iaSeq) $("iaBtn").disabled = false;
    }
}
$("iaBtn").addEventListener("click", searchArchive);

// ---------------------------------------------------------------------------
// YouTube: поиск (Data API через Worker) + официальный видимый встроенный плеер.
// Аудио не извлекается и не воспроизводится скрыто.
// ---------------------------------------------------------------------------

let ytSeq = 0;

function resetYouTube() {
    ytSeq++;
    $("ytList").replaceChildren();
    $("ytStatus").textContent = "";
    $("ytBtn").disabled = false;
    $("ytBlock").hidden = !lastQuery;
}

function renderYouTube(tracks) {
    const list = $("ytList");
    list.replaceChildren();
    for (const track of tracks) {
        const row = el("li", "track-row");
        const main = el("button", "track-main");
        main.type = "button";
        const thumb = el("div", "yt-thumb");
        const img = el("img");
        img.src = track.thumbnail;
        img.alt = "";
        img.loading = "lazy";
        img.referrerPolicy = "no-referrer";
        thumb.appendChild(img);
        const text = el("div", "track-text");
        text.append(el("div", "track-title", track.title), el("div", "track-artist", track.performer));
        main.append(thumb, text, el("div", "track-duration", formatTime(track.duration)));
        main.addEventListener("click", () => openYouTube(track));
        row.appendChild(main);
        list.appendChild(row);
    }
}

function openYouTube(track) {
    if (!audio.paused) togglePlay();
    const frame = el("div", "yt-frame");
    const iframe = el("iframe");
    iframe.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(track.videoId)}?autoplay=1&playsinline=1&rel=0`;
    iframe.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
    iframe.allowFullscreen = true;
    iframe.title = track.title;
    frame.appendChild(iframe);
    const actions = el("div", "yt-actions");
    const open = el("button", "ghost-btn small", t("yt.open"));
    open.type = "button";
    open.addEventListener("click", () => { if (tg?.openLink) tg.openLink(track.pageUrl); else window.open(track.pageUrl, "_blank", "noopener"); });
    const close = el("button", "ghost-btn small", t("yt.close"));
    close.type = "button";
    close.addEventListener("click", closeYouTube);
    const similar = el("button", "ghost-btn small", t("yt.similar"));
    similar.type = "button";
    similar.addEventListener("click", () => { closeSheet(); searchYouTube({ query: track.performer, exclude: track.title }); });
    actions.append(open, similar, close);
    openSheet({ head: sheetHead(track.title, track.performer), body: [frame, actions] });
}

function closeYouTube() { closeSheet(); }

async function searchYouTube({ query = lastQuery, exclude = "" } = {}) {
    if (!query) return;
    const seq = ++ytSeq;
    const status = $("ytStatus");
    status.textContent = t("yt.loading");
    $("ytBtn").disabled = true;
    try {
        const data = await api("/api/yt/search", { query, exclude });
        if (seq !== ytSeq) return;
        const tracks = data.tracks || [];
        status.textContent = tracks.length ? "" : t("yt.none");
        renderYouTube(tracks);
    } catch (error) {
        if (seq !== ytSeq) return;
        const messages = { yt_quota: t("yt.quota"), yt_disabled: t("yt.disabled"), yt_unavailable: t("yt.failed") };
        status.textContent = messages[error.code] || t("yt.failed");
    } finally {
        if (seq === ytSeq) $("ytBtn").disabled = false;
    }
}
$("ytBtn").addEventListener("click", () => searchYouTube());

$("searchForm").addEventListener("submit", event => {
    event.preventDefault();
    clearTimeout(searchTimer);
    runSearch($("searchInput").value);
    $("searchInput").blur();
});

$("searchInput").addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => runSearch($("searchInput").value), 400);
});

let requestVisible = false;

function renderRequestBox(show) {
    if (typeof show === "boolean") requestVisible = show;
    const box = $("requestBox");
    box.hidden = !requestVisible || !lastQuery;
    if (box.hidden) return;
    $("requestText").textContent = t("request.notfound", { q: lastQuery });
    const used = state.me?.usage?.requestsToday ?? 0;
    const limit = limits().dailyRequests ?? FREE_LIMITS.dailyRequests;
    $("requestQuota").textContent = t("request.quota", { used, limit });
}

$("requestBtn").addEventListener("click", async () => {
    const button = $("requestBtn");
    if (!lastQuery) return;
    button.disabled = true;
    try {
        const data = await api("/api/request", { query: lastQuery });
        if (state.me && !data.duplicate) {
            state.me.usage.requestsToday = (state.me.usage.requestsToday || 0) + 1;
            store.set("vkmx.me", state.me);
        }
        renderRequestBox();
        haptic("medium");
        if (data.duplicate) showMessage(t("request.dup"), t("request.dup.text"));
        else showMessage(t("request.sent"), t("request.sent.text"));
    } catch (error) {
        if (error.code === "request_limit") openUpsellSheet("up.title.request", error.message);
        else showMessage(t("request.fail"), error.message);
    } finally {
        button.disabled = false;
    }
});

// ---------------------------------------------------------------------------
// Шторка (bottom sheet)
// ---------------------------------------------------------------------------

function openSheet({ head, body }) {
    const sheet = $("sheet");
    const backdrop = $("sheetBackdrop");
    $("sheetHead").replaceChildren(...(head ? [head] : []));
    $("sheetBody").replaceChildren(...(Array.isArray(body) ? body : [body]));
    sheet.hidden = false;
    backdrop.hidden = false;
    requestAnimationFrame(() => sheet.classList.add("open"));
}

function closeSheet() {
    const sheet = $("sheet");
    if (sheet.hidden) return;
    sheet.classList.remove("open");
    $("sheetBackdrop").hidden = true;
    setTimeout(() => {
        if (sheet.classList.contains("open")) return;
        sheet.hidden = true;
        // Останавливаем встроенный плеер YouTube, если он был открыт в шторке.
        $("sheetBody").querySelectorAll(".yt-frame").forEach(node => node.remove());
    }, 240);
}

$("sheetBackdrop").addEventListener("click", closeSheet);

function sheetHead(title, sub) {
    const box = el("div");
    box.append(el("div", "sheet-title", title));
    if (sub) box.appendChild(el("div", "sheet-sub", sub));
    return box;
}

function actionRow(iconName, label, handler, { danger = false, tag = "", disabled = false } = {}) {
    const row = el("button", `action-row${danger ? " danger" : ""}`);
    row.type = "button";
    row.disabled = disabled;
    row.appendChild(icon(iconName));
    row.appendChild(el("span", "", label));
    if (tag) row.appendChild(el("span", "tag", tag));
    row.addEventListener("click", () => {
        closeSheet();
        handler();
    });
    return row;
}

function openUpsellSheet(titleKey, text) {
    track("premium_sheet");
    const body = el("div");
    body.appendChild(el("div", "sheet-text", text || t("up.text.premium")));
    body.appendChild(el("div", "up-benefits", t("up.benefits")));
    // Тарифы прямо в окне: человек хочет функцию именно сейчас, поэтому покупка в один шаг.
    const packs = state.me?.packs || { 7: { stars: 89 }, 30: { stars: 199 }, 90: { stars: 749 } };
    const first = state.me?.firstOffer?.[7];
    const grid = el("div", "pack-grid");
    for (const [days, labelKey] of [[7, "packs.d7"], [30, "packs.d30"], [90, "packs.d90"]]) {
        const price = days === 7 && first ? first : packs[days]?.stars;
        if (!price) continue;
        const cell = el("div", "pack");
        cell.append(el("div", "pack-days", t(labelKey)));
        const buy = el("button", "buy-btn", days === 7 && first ? t("packs.first", { stars: price }) : t("packs.buy", { stars: price }));
        buy.type = "button";
        buy.dataset.days = String(days);
        buy.dataset.price = String(price);
        buy.addEventListener("click", () => {
            closeSheet();
            if (days === 30) buyPlan("premium", price, buy);
            else buyPack(buy);
        });
        cell.append(buy);
        grid.append(cell);
    }
    if (grid.children.length) body.appendChild(grid);
    const actions = el("div", "sheet-actions");
    const help = el("button", "ghost-btn", t("stars.btn"));
    help.type = "button";
    help.addEventListener("click", () => { closeSheet(); setTimeout(openStarsHelp, 260); });
    actions.appendChild(help);
    const go = el("button", "ghost-btn", t("up.btn"));
    go.type = "button";
    go.addEventListener("click", () => {
        closeSheet();
        closeNowPlaying();
        showView("premium");
    });
    const later = el("button", "ghost-btn", t("up.later"));
    later.type = "button";
    later.addEventListener("click", closeSheet);
    actions.append(go, later);
    body.appendChild(actions);
    openSheet({ head: sheetHead(t(titleKey)), body });
}

function promptName({ title, initial = "" }) {
    return new Promise(resolve => {
        const input = el("input", "sheet-input");
        input.type = "text";
        input.maxLength = 60;
        input.value = initial;
        input.placeholder = t("pl.name.placeholder");

        const actions = el("div", "sheet-actions");
        const save = el("button", "primary-btn", t("pl.save"));
        save.type = "button";
        const cancel = el("button", "ghost-btn", t("common.cancel"));
        cancel.type = "button";
        actions.append(save, cancel);

        let done = false;
        const finish = value => {
            if (done) return;
            done = true;
            closeSheet();
            resolve(value);
        };
        save.addEventListener("click", () => finish(input.value.trim() || null));
        cancel.addEventListener("click", () => finish(null));
        input.addEventListener("keydown", event => {
            if (event.key === "Enter") finish(input.value.trim() || null);
        });
        $("sheetBackdrop").addEventListener("click", () => finish(null), { once: true });

        openSheet({ head: sheetHead(title), body: [input, actions] });
        setTimeout(() => input.focus(), 260);
    });
}

// ---------------------------------------------------------------------------
// Меню трека
// ---------------------------------------------------------------------------

function openTrackSheet(track, options = {}) {
    if (track.external) {
        const openLink = url => {
            if (!url) return;
            if (tg?.openLink) tg.openLink(url);
            else window.open(url, "_blank", "noopener");
        };
        openSheet({
            head: sheetHead(track.title, track.copyrightNotice || `${track.performer || t("np.unknown_artist")} · ${track.license}`),
            body: [
                actionRow("share", t("source.open"), () => openLink(track.pageUrl)),
                ...(track.licenseUrl ? [actionRow("share", t("source.license"), () => openLink(track.licenseUrl))] : []),
                actionRow("left", t("act.cancel"), () => {})
            ]
        });
        return;
    }
    const rows = [];
    const fav = state.favIds.has(track.id);

    rows.push(actionRow("heart", t(fav ? "act.fav.remove" : "act.fav.add"), () => toggleFavorite(track)));

    rows.push(actionRow("next", t("q.next"), () => queueNext(track), { tag: isPremium() ? "" : "PREMIUM" }));

    rows.push(actionRow("folder", t("pl.pick"), () => openPlaylistPicker(track), {
        tag: isPremium() ? "" : "PREMIUM"
    }));

    if (isDownloaded(track)) {
        rows.push(actionRow("trash", t("act.dl.remove"), () => removeDownload(track)));
    } else {
        rows.push(actionRow("download", t("act.dl"), () => downloadTrack(track), {
            tag: isPremium() ? "" : "PREMIUM"
        }));
    }

    if (options.context === "playlist" && state.openPlaylist) {
        rows.push(actionRow("trash", t("act.pl.remove"), () => removeFromPlaylist(track), { danger: true }));
    }

    rows.push(actionRow("share", t("share.btn"), () => shareTrack(track)));
    if (track.performer) rows.push(actionRow("note", t("artist.open"), () => openArtist(track.performer)));
    rows.push(actionRow("trash", t("track.dislike"), () => dislikeTrack(track)));
    if (state.me?.isAdmin) {
        rows.push(actionRow("note", t("admin.tags"), () => editTrackTags(track)));
        rows.push(actionRow("edit", t("admin.track.edit"), () => adminEditTrack(track)));
    }
    const cancel = actionRow("left", t("act.cancel"), () => {});
    rows.push(cancel);

    openSheet({
        head: sheetHead(track.title, track.performer || t("np.unknown_artist")),
        body: rows
    });
}

// ---------------------------------------------------------------------------
// Избранное
// ---------------------------------------------------------------------------

async function loadFavorites() {
    const status = $("favStatus");
    if (!tg?.initData || !state.online) {
        status.textContent = state.online ? t("search.tg") : t("net.offline");
        return;
    }
    try {
        const data = await api("/api/favorites", { action: "list" });
        state.favIds = new Set(data.ids || []);
        state.favTracks = data.tracks || [];
        status.textContent = state.favTracks.length
            ? t("lib.fav.count", { n: state.favTracks.length, limit: data.limit ?? limits().favorites })
            : t("lib.fav.empty");
        renderTracks($("favList"), state.favTracks, { context: "favorites" });
        updateFavButton();
    } catch (error) {
        status.textContent = error.message;
    }
}

async function toggleFavorite(track) {
    if (!track) return;
    if (track.external) { toast(t("ia.nofav")); return; }
    if (!tg?.initData || !state.online) {
        toast(state.online ? t("search.tg") : t("net.offline"));
        return;
    }
    const wasFav = state.favIds.has(track.id);
    if (wasFav) state.favIds.delete(track.id); else state.favIds.add(track.id);
    updateFavButton();
    haptic();
    try {
        await api("/api/favorites", { action: wasFav ? "remove" : "add", trackId: track.id });
        if (!wasFav) waveSignal(track, 1.5);
        toast(t(wasFav ? "fav.removed" : "fav.added"));
        if (state.me?.usage) {
            state.me.usage.favorites = Math.max(0, (state.me.usage.favorites || 0) + (wasFav ? -1 : 1));
            store.set("vkmx.me", state.me);
        }
        if (state.view === "library" && state.segment === "favorites") loadFavorites();
    } catch (error) {
        if (wasFav) state.favIds.add(track.id); else state.favIds.delete(track.id);
        updateFavButton();
        if (error.code === "fav_limit") openUpsellSheet("up.title.fav", error.message);
        else toast(error.message);
    }
}

function updateFavButton() {
    const button = $("npFav");
    const on = Boolean(state.current && state.favIds.has(state.current.id));
    button.setAttribute("aria-pressed", String(on));
    setIcon(button, on ? "heart-fill" : "heart");
    button.disabled = !state.current || state.isLocalFile;
}

$("npFav").addEventListener("click", () => toggleFavorite(state.current));

async function ensureFavoriteIds() {
    if (!tg?.initData || !state.online) return;
    try {
        const data = await api("/api/favorites", { action: "list" });
        state.favIds = new Set(data.ids || []);
        updateFavButton();
    } catch { /* не критично */ }
}

// ---------------------------------------------------------------------------
// Плейлисты (PREMIUM)
// ---------------------------------------------------------------------------

async function loadPlaylists() {
    const locked = $("plLocked");
    const home = $("plHome");
    const detail = $("plDetail");
    const status = $("plStatus");

    if (!tg?.initData || !state.online) {
        locked.hidden = true;
        home.hidden = false;
        detail.hidden = true;
        status.textContent = state.online ? t("search.tg") : t("net.offline");
        return;
    }

    try {
        const data = await api("/api/playlists", { action: "list" });
        if (data.locked) {
            locked.hidden = false;
            $("plKept").hidden = true;
            home.hidden = true;
            detail.hidden = true;
            return;
        }
        state.playlists = data.playlists || [];
        locked.hidden = true;
        if (state.openPlaylist) {
            home.hidden = true;
            detail.hidden = false;
            await loadPlaylistDetail(state.openPlaylist.id);
        } else {
            home.hidden = false;
            detail.hidden = true;
            renderPlaylists();
        }
    } catch (error) {
        home.hidden = false;
        status.textContent = error.message;
    }
}

function renderPlaylists() {
    const list = $("plList");
    list.replaceChildren();
    $("plStatus").textContent = state.playlists.length ? "" : t("pl.empty");
    for (const playlist of state.playlists) {
        const item = el("li");
        const button = el("button", "pl-item");
        button.type = "button";
        const art = el("span", "pl-art");
        art.appendChild(icon("note"));
        const meta = el("span", "track-meta");
        meta.append(el("span", "pl-name", playlist.name), el("span", "pl-count", t("pl.count", { n: playlist.count })));
        button.append(art, meta);
        button.addEventListener("click", () => {
            state.openPlaylist = { id: playlist.id, name: playlist.name };
            loadPlaylists();
        });
        item.appendChild(button);
        list.appendChild(item);
    }
}

async function loadPlaylistDetail(id) {
    try {
        const data = await api("/api/playlists", { action: "get", id });
        state.openPlaylist = { id: data.playlist.id, name: data.playlist.name, tracks: data.tracks };
        $("plTitle").textContent = data.playlist.name;
        $("plSub").textContent = t("pl.count", { n: data.tracks.length });
        $("plTracksStatus").textContent = data.tracks.length ? "" : t("pl.empty.tracks");
        renderTracks($("plTracks"), data.tracks, { context: "playlist" });
    } catch (error) {
        if (error.code === "pl_not_found") {
            state.openPlaylist = null;
            loadPlaylists();
        } else {
            $("plTracksStatus").textContent = error.message;
        }
    }
}

$("plBack").addEventListener("click", () => {
    state.openPlaylist = null;
    loadPlaylists();
});

$("plNewBtn").addEventListener("click", async () => {
    const name = await promptName({ title: t("pl.name.title") });
    if (!name) return;
    try {
        await api("/api/playlists", { action: "create", name });
        haptic("medium");
        loadPlaylists();
    } catch (error) {
        if (error.code === "pl_limit") showMessage(t("pl.new"), error.message);
        else toast(error.message);
    }
});

$("plRename").addEventListener("click", async () => {
    if (!state.openPlaylist) return;
    const name = await promptName({ title: t("pl.rename"), initial: state.openPlaylist.name });
    if (!name) return;
    try {
        await api("/api/playlists", { action: "rename", id: state.openPlaylist.id, name });
        loadPlaylists();
    } catch (error) {
        toast(error.message);
    }
});

$("plDelete").addEventListener("click", async () => {
    if (!state.openPlaylist) return;
    const ok = await confirmDialog(t("pl.delete"), t("pl.delete.confirm", { name: state.openPlaylist.name }), t("pl.delete"));
    if (!ok) return;
    try {
        await api("/api/playlists", { action: "delete", id: state.openPlaylist.id });
        state.openPlaylist = null;
        toast(t("pl.removed"));
        loadPlaylists();
    } catch (error) {
        toast(error.message);
    }
});

$("plPlay").addEventListener("click", () => {
    const tracks = state.openPlaylist?.tracks || [];
    if (tracks.length) playFromList(tracks, 0, "playlist");
});

async function removeFromPlaylist(track) {
    if (!state.openPlaylist) return;
    try {
        await api("/api/playlists", { action: "remove", id: state.openPlaylist.id, trackId: track.id });
        toast(t("pl.removed"));
        loadPlaylistDetail(state.openPlaylist.id);
    } catch (error) {
        toast(error.message);
    }
}

async function openPlaylistPicker(track) {
    if (!isPremium()) {
        openUpsellSheet("up.title.premium", t("lock.playlists.text"));
        return;
    }
    if (!tg?.initData || !state.online) {
        toast(state.online ? t("search.tg") : t("net.offline"));
        return;
    }
    try {
        const data = await api("/api/playlists", { action: "list" });
        if (data.locked) {
            openUpsellSheet("up.title.premium", t("lock.playlists.text"));
            return;
        }
        const rows = [];
        const create = actionRow("plus", t("pl.new"), async () => {
            const name = await promptName({ title: t("pl.name.title") });
            if (!name) return;
            try {
                const created = await api("/api/playlists", { action: "create", name });
                await addToPlaylist(created.playlist.id, track);
            } catch (error) {
                toast(error.message);
            }
        });
        rows.push(create);
        for (const playlist of data.playlists) {
            rows.push(actionRow("folder", `${playlist.name} · ${playlist.count}`, () => addToPlaylist(playlist.id, track)));
        }
        openSheet({ head: sheetHead(t("pl.pick"), track.title), body: rows });
    } catch (error) {
        toast(error.message);
    }
}

async function addToPlaylist(playlistId, track) {
    try {
        const data = await api("/api/playlists", { action: "add", id: playlistId, trackId: track.id });
        toast(t(data.added ? "pl.added" : "pl.already"));
        haptic();
        if (state.view === "library" && state.segment === "playlists") loadPlaylists();
    } catch (error) {
        toast(error.message);
    }
}

// ---------------------------------------------------------------------------
// Загрузки (PREMIUM, офлайн)
// ---------------------------------------------------------------------------

const downloading = new Set();

async function downloadTrack(track) {
    if (track.external) { toast(t("ia.nodl")); return; }
    if (!isPremium()) {
        openUpsellSheet("up.title.premium", t("lock.downloads.text"));
        return;
    }
    if (!Offline.supported()) {
        showMessage(t("act.dl"), t("dl.unsupported"));
        return;
    }
    if (!tg?.initData || !state.online) {
        toast(state.online ? t("search.tg") : t("net.offline"));
        return;
    }
    if (downloading.has(track.id)) return;
    downloading.add(track.id);
    const status = $("npStatus");
    try {
        const info = await api("/api/download", { trackId: track.id });
        const onProgress = ratio => {
            const text = t("dl.progress", { p: Math.round(ratio * 100) });
            if (state.current?.id === track.id) status.textContent = text;
        };
        onProgress(0);
        toast(t("dl.progress", { p: 0 }));
        await Offline.save(info.track || track, {
            audioUrl: info.streamUrl,
            coverUrl: info.track?.coverUrl || track.coverUrl,
            onProgress
        });
        haptic("medium");
        toast(t("dl.done"));
        if (state.current?.id === track.id) status.textContent = "";
        updateDownloadButton();
        refreshOpenLists();
    } catch (error) {
        if (state.current?.id === track.id) status.textContent = "";
        if (error.code === "premium_required") openUpsellSheet("up.title.premium", error.message);
        else if (error instanceof Offline.OfflineError) {
            toast(t(error.code === "nospace" ? "dl.nospace" : error.code === "unsupported" ? "dl.unsupported" : "dl.failed"));
        } else toast(error.message || t("dl.failed"));
    } finally {
        downloading.delete(track.id);
    }
}

async function removeDownload(track) {
    await Offline.remove(track.id);
    toast(t("dl.removed"));
    updateDownloadButton();
    refreshOpenLists();
}

function updateDownloadButton() {
    const button = $("npDownload");
    const has = Boolean(state.current && isDownloaded(state.current));
    setIcon(button, has ? "check" : "download");
    button.classList.toggle("on", has && downloadsUnlocked());
    button.disabled = !state.current || state.isLocalFile;
}

$("npDownload").addEventListener("click", () => {
    const track = state.current;
    if (!track) return;
    if (isDownloaded(track)) removeDownload(track);
    else downloadTrack(track);
});

function renderDownloads() {
    const locked = $("dlLocked");
    const home = $("dlHome");
    const items = Offline.list();

    // Скачанное остаётся на устройстве, но доступно только на PREMIUM.
    if (!isPremium() && !items.length) {
        locked.hidden = false;
        home.hidden = true;
        return;
    }
    locked.hidden = true;
    home.hidden = false;

    $("dlExpired").hidden = isPremium();
    const tracks = items.map(item => ({
        id: item.id,
        title: item.title,
        performer: item.performer,
        duration: item.duration,
        coverUrl: null
    }));
    $("dlEmpty").hidden = tracks.length > 0;
    $("dlStorage").textContent = tracks.length ? t("dl.storage", { size: formatSize(Offline.totalSize()) }) : "";
    $("dlClear").hidden = tracks.length === 0;
    renderTracks($("dlList"), tracks, { context: "downloads" });
}

$("dlClear").addEventListener("click", async () => {
    const ok = await confirmDialog(t("dl.clear"), t("dl.clear.confirm"), t("dl.clear"));
    if (!ok) return;
    await Offline.clear();
    toast(t("dl.removed"));
    updateDownloadButton();
    renderDownloads();
});

// ---------------------------------------------------------------------------
// Библиотека (обновление текущей вкладки)
// ---------------------------------------------------------------------------

function refreshLibrary() {
    if (state.view !== "library") return;
    if (state.segment === "favorites") loadFavorites();
    else if (state.segment === "playlists") loadPlaylists();
    else renderDownloads();
}

function refreshOpenLists() {
    for (const [id, tracks, context] of [
        ["homeList", state.homeTracks, "home"],
        ["searchList", state.searchTracks, "search"],
        ["favList", state.favTracks, "favorites"]
    ]) {
        if (tracks.length) renderTracks($(id), tracks, { context });
    }
    if (state.view === "library" && state.segment === "downloads") renderDownloads();
    markCurrentRows();
}

function updatePremiumLocks() {
    for (const button of $$(".fx-btn.premium-fx")) button.classList.toggle("unlocked", isPremium());
    updateDownloadButton();
}

// ---------------------------------------------------------------------------
// Звук: аудио, цепочка эффектов
// ---------------------------------------------------------------------------

const audio = $("audioPlayer");

let audioCtx = null;
let chain = null;
const fx = { bass: false, maxbass: false, s8d: false, reverb: false };

function buildImpulse(ctx) {
    const length = Math.floor(ctx.sampleRate * 2.2);
    const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let channel = 0; channel < 2; channel++) {
        const data = impulse.getChannelData(channel);
        for (let i = 0; i < length; i++) {
            data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, 2.6);
        }
    }
    return impulse;
}

const effectsActive = () => Object.values(fx).some(Boolean);

function ensureAudioChain() {
    if (chain) return chain;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    try {
        audioCtx = new Ctx();
        const source = audioCtx.createMediaElementSource(audio);
        const bass = audioCtx.createBiquadFilter();
        bass.type = "lowshelf";
        bass.frequency.value = 150;
        bass.gain.value = 0;

        const dry = audioCtx.createGain();
        const wet = audioCtx.createGain();
        const convolver = audioCtx.createConvolver();
        convolver.buffer = buildImpulse(audioCtx);
        dry.gain.value = 1;
        wet.gain.value = 0;

        const panner = audioCtx.createStereoPanner();
        panner.pan.value = 0;

        const lfo = audioCtx.createOscillator();
        const lfoDepth = audioCtx.createGain();
        lfo.frequency.value = 0.12;
        lfoDepth.gain.value = 0;
        lfo.connect(lfoDepth);
        lfoDepth.connect(panner.pan);
        lfo.start();

        source.connect(bass);
        bass.connect(dry);
        bass.connect(convolver);
        convolver.connect(wet);
        dry.connect(panner);
        wet.connect(panner);
        panner.connect(audioCtx.destination);

        chain = { bass, dry, wet, panner, lfoDepth };
        applyEffects();
        return chain;
    } catch {
        chain = null;
        return null;
    }
}

function applyEffects() {
    if (!chain) return;
    const now = audioCtx.currentTime;
    const gain = fx.maxbass ? 15 : fx.bass ? 9 : 0;
    chain.bass.gain.setTargetAtTime(gain, now, 0.05);
    chain.wet.gain.setTargetAtTime(fx.reverb ? 0.38 : 0, now, 0.08);
    chain.dry.gain.setTargetAtTime(fx.reverb ? 0.85 : 1, now, 0.08);
    chain.lfoDepth.gain.setTargetAtTime(fx.s8d ? 0.75 : 0, now, 0.1);
    if (!fx.s8d) chain.panner.pan.setTargetAtTime(0, now, 0.1);
}

function effectAllowed(name) {
    if (name === "maxbass" || name === "reverb") return isPremium();
    return GATE_BASIC_EFFECTS ? plan() !== "free" : true;
}

function setEffect(name, on) {
    if (name === "bass" && on) fx.maxbass = false;
    if (name === "maxbass" && on) fx.bass = false;
    fx[name] = on;
    if (on && !chain) ensureAudioChain();
    applyEffects();
    for (const button of $$(".fx-btn")) button.setAttribute("aria-pressed", String(Boolean(fx[button.dataset.fx])));
    store.set("vkmx.fx", fx);
}

for (const button of $$(".fx-btn")) {
    button.addEventListener("click", () => {
        const name = button.dataset.fx;
        if (!effectAllowed(name)) {
            openUpsellSheet("up.title.premium", t("up.text.premium"));
            return;
        }
        haptic();
        setEffect(name, !fx[name]);
    });
}

// Если подписка закончилась — выключаем платные эффекты.
function enforceEffectAccess() {
    for (const name of Object.keys(fx)) {
        if (fx[name] && !effectAllowed(name)) fx[name] = false;
    }
    applyEffects();
    for (const button of $$(".fx-btn")) button.setAttribute("aria-pressed", String(Boolean(fx[button.dataset.fx])));
}

// ---------------------------------------------------------------------------
// Воспроизведение
// ---------------------------------------------------------------------------

function playFromList(tracks, index, context) {
    playTrackList(tracks, index, context, 0);
}

function playTrackList(tracks, index, context, startAt = 0) {
    state.context = context;
    state.queue = tracks.slice();
    state.queueIndex = index;
    state.isLocalFile = false;
    loadTrack(state.queue[index], { startAt });
}

async function resolveSource(track) {
    // External open-catalog audio uses an authenticated ticket and allowlisted Worker proxy.
    if (track.external) {
        if (!state.online) throw new ApiError(t("net.offline"), 0, "network");
        const data = await api("/api/external/play", {
            source: track.sourceKey || "ia",
            upstreamUrl: track.upstreamUrl || track.streamUrl,
            pageUrl: track.pageUrl,
            sourceProof: track.sourceProof
        });
        return { url: data.streamUrl, offline: false };
    }
    // Скачанное и разблокированное играет без сети.
    if (isDownloaded(track) && downloadsUnlocked()) {
        const url = await Offline.audioUrl(track.id);
        if (url) return { url, offline: true };
    }
    if (!tg?.initData) throw new ApiError(t("search.tg"), 401, "no_telegram");
    if (!state.online) throw new ApiError(t("net.offline"), 0, "network");
    const data = await api("/api/play", { trackId: track.id });
    return { url: data.streamUrl, offline: false };
}

async function loadTrack(track, { startAt = 0 } = {}) {
    if (!track) return;
    const token = ++state.playToken;
    state.current = track;
    renderCurrentTrackInfo();
    showMini();
    $("npStatus").textContent = t("np.loading");
    $("btnPlay").disabled = true;
    markCurrentRows();

    let source;
    try {
        source = await resolveSource(track);
    } catch (error) {
        if (token !== state.playToken) return;
        $("npStatus").textContent = "";
        $("btnPlay").disabled = false;
        toast(error.message || t("np.error"));
        updatePlayState();
        return;
    }
    if (token !== state.playToken) return;

    // Web Audio подключаем только если включён эффект: прямой <audio> продолжает играть при заблокированном экране
    // и при переходе в другое приложение, а звук через AudioContext система в фоне может заглушить.
    if (effectsActive()) ensureAudioChain();
    if (audioCtx?.state === "suspended") audioCtx.resume().catch(() => {});

    audio.src = source.url;
    audio.playbackRate = Number($("speedControl").value) || 1;
    audio._startAt = startAt;
    audio._offline = source.offline;
    try {
        await audio.play();
    } catch {
        /* автозапуск мог быть заблокирован — пользователь нажмёт play */
    }
    if (token !== state.playToken) return;
    $("btnPlay").disabled = false;
    $("npStatus").textContent = "";
    pushRecent(track);
    renderPlayerNote();
    updateMediaSession();
    updatePlayState();
}

audio.addEventListener("loadedmetadata", () => {
    if (audio._startAt > 0 && audio._startAt < (audio.duration || Infinity) - 1) {
        try { audio.currentTime = audio._startAt; } catch { /* не критично */ }
    }
    audio._startAt = 0;
    $("timeTotal").textContent = formatTime(audio.duration);
});

audio.addEventListener("play", updatePlayState);
audio.addEventListener("pause", () => {
    updatePlayState();
    saveResume();
});
audio.addEventListener("ended", () => {
    if (state.context === "radio" && state.current) waveSignal(state.current, 0.5);
    if (sleepOnEnded()) return;
    if (state.repeat === "one") {
        audio.currentTime = 0;
        audio.play().catch(() => {});
        return;
    }
    nextTrack(true);
});
audio.addEventListener("error", () => {
    if (!audio.getAttribute("src")) return;
    $("npStatus").textContent = "";
    toast(state.isLocalFile ? t("np.format") : t("np.error"));
    updatePlayState();
});

let lastResumeSave = 0;
audio.addEventListener("timeupdate", () => {
    const duration = audio.duration || 0;
    const ratio = duration ? audio.currentTime / duration : 0;
    $("miniProgress").style.width = `${ratio * 100}%`;
    if (!seeking) {
        $("seekBar").value = String(Math.round(ratio * 1000));
        $("seekBar").style.setProperty("--p", `${ratio * 100}%`);
        $("timeCur").textContent = formatTime(audio.currentTime);
    }
    $("timeTotal").textContent = formatTime(duration);
    if (Date.now() - lastResumeSave > 5000) saveResume();
    syncPositionState();
});

function saveResume() {
    lastResumeSave = Date.now();
    if (!state.current || state.isLocalFile) return;
    const position = Math.floor(audio.currentTime || 0);
    const duration = audio.duration || state.current.duration || 0;
    // Почти дослушанный трек не предлагаем «продолжить».
    if (duration && position > duration - 5) {
        store.set("vkmx.resume", null);
        return;
    }
    store.set("vkmx.resume", { track: state.current, position });
}

window.addEventListener("pagehide", saveResume);
document.addEventListener("visibilitychange", () => {
    if (document.hidden) saveResume();
    else if (audioCtx?.state === "suspended" && !audio.paused) audioCtx.resume().catch(() => {});
});
window.addEventListener("pageshow", () => {
    if (audioCtx?.state === "suspended" && !audio.paused) audioCtx.resume().catch(() => {});
});

function updatePlayState() {
    const playing = !audio.paused && !audio.ended && Boolean(audio.getAttribute("src"));
    setIcon($("btnPlay"), playing ? "pause" : "play");
    setIcon($("miniToggle"), playing ? "pause" : "play");
    $("btnPlay").setAttribute("aria-label", t(playing ? "aria.pause" : "aria.play"));
    $("miniToggle").setAttribute("aria-label", t(playing ? "aria.pause" : "aria.play"));
    $("visualizer").classList.toggle("playing", playing);
    updateRadioOrb(playing);
    markCurrentRows();
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = playing ? "playing" : "paused";
}

function togglePlay() {
    if (!state.current) return;
    if (audio.paused) {
        if (!audio.getAttribute("src")) {
            loadTrack(state.current);
            return;
        }
        if (audioCtx?.state === "suspended") audioCtx.resume().catch(() => {});
        audio.play().catch(() => {});
    } else {
        audio.pause();
    }
}

$("btnPlay").addEventListener("click", togglePlay);
$("miniToggle").addEventListener("click", togglePlay);

function randomIndex(length, exclude) {
    if (length <= 1) return 0;
    let index;
    do { index = Math.floor(Math.random() * length); } while (index === exclude);
    return index;
}

function nextTrack(auto = false) {
    if (!state.queue.length) return;
    const radio = state.context === "radio";
    // Быстрый пропуск в волне — сигнал «не нравится этот исполнитель»
    if (radio && !auto && state.current && audio.currentTime < 20) waveSignal(state.current, -1);
    if (radio && state.queue.length - state.queueIndex <= 5) waveRefill();
    let index = state.queueIndex + 1;
    if (state.shuffle) index = randomIndex(state.queue.length, state.queueIndex);
    if (index >= state.queue.length) {
        if (state.repeat === "all" || !auto || radio) index = 0;
        else {
            audio.pause();
            audio.currentTime = 0;
            updatePlayState();
            return;
        }
    }
    state.queueIndex = index;
    loadTrack(state.queue[index]);
}

function prevTrack() {
    if (!state.queue.length) return;
    if (audio.currentTime > 3) {
        audio.currentTime = 0;
        return;
    }
    let index = state.queueIndex - 1;
    if (state.shuffle) index = randomIndex(state.queue.length, state.queueIndex);
    if (index < 0) index = state.queue.length - 1;
    state.queueIndex = index;
    loadTrack(state.queue[index]);
}

$("btnNext").addEventListener("click", () => nextTrack(false));
$("btnPrev").addEventListener("click", prevTrack);

$("btnShuffle").addEventListener("click", () => {
    state.shuffle = !state.shuffle;
    $("btnShuffle").setAttribute("aria-pressed", String(state.shuffle));
    $("btnShuffle").classList.toggle("on", state.shuffle);
});

$("btnRepeat").addEventListener("click", () => {
    state.repeat = state.repeat === "off" ? "all" : state.repeat === "all" ? "one" : "off";
    $("btnRepeat").setAttribute("aria-pressed", String(state.repeat !== "off"));
    $("btnRepeat").classList.toggle("on", state.repeat !== "off");
    $("repeatOne").hidden = state.repeat !== "one";
});

let seeking = false;
const seekBar = $("seekBar");
seekBar.addEventListener("input", () => {
    seeking = true;
    const ratio = Number(seekBar.value) / 1000;
    seekBar.style.setProperty("--p", `${ratio * 100}%`);
    $("timeCur").textContent = formatTime((audio.duration || 0) * ratio);
});
seekBar.addEventListener("change", () => {
    const ratio = Number(seekBar.value) / 1000;
    if (Number.isFinite(audio.duration)) audio.currentTime = audio.duration * ratio;
    seeking = false;
});

$("volumeControl").addEventListener("input", event => {
    audio.volume = Number(event.target.value);
});
$("speedControl").addEventListener("change", event => {
    audio.playbackRate = Number(event.target.value) || 1;
});

// ---------------------------------------------------------------------------
// Плеер на весь экран / мини-плеер
// ---------------------------------------------------------------------------

function showMini() {
    $("miniPlayer").hidden = false;
    document.body.classList.add("has-mini");
}

// Фон полноэкранного плеера подстраивается под цвет обложки (если обложку нельзя прочитать — берём цвет трека).
function applyPlayerTheme(track) {
    const np = $("nowPlaying");
    const h = trackHue(track);
    const fallback = () => {
        np.style.setProperty("--np-c1", `hsl(${h} 80% 45%)`);
        np.style.setProperty("--np-c2", `hsl(${(h + 40) % 360} 70% 22%)`);
    };
    fallback();
    if (!track.coverUrl || !state.online) return;
    const probe = new Image();
    probe.crossOrigin = "anonymous";
    probe.onload = () => {
        if (state.current?.id !== track.id) return;
        try {
            const canvas = document.createElement("canvas");
            canvas.width = canvas.height = 8;
            const ctx = canvas.getContext("2d", { willReadFrequently: true });
            ctx.drawImage(probe, 0, 0, 8, 8);
            const data = ctx.getImageData(0, 0, 8, 8).data;
            let r = 0, g = 0, b = 0, n = 0;
            for (let i = 0; i < data.length; i += 4) {
                const max = Math.max(data[i], data[i + 1], data[i + 2]);
                const min = Math.min(data[i], data[i + 1], data[i + 2]);
                const weight = 1 + (max - min) / 64; // яркие цвета важнее серых
                r += data[i] * weight; g += data[i + 1] * weight; b += data[i + 2] * weight; n += weight;
            }
            r = Math.round(r / n); g = Math.round(g / n); b = Math.round(b / n);
            np.style.setProperty("--np-c1", `rgb(${Math.min(255, r + 25)}, ${Math.min(255, g + 25)}, ${Math.min(255, b + 25)})`);
            np.style.setProperty("--np-c2", `rgb(${Math.round(r * 0.45)}, ${Math.round(g * 0.45)}, ${Math.round(b * 0.45)})`);
        } catch { /* обложка недоступна для чтения: остаётся цвет трека */ }
    };
    probe.src = track.coverUrl;
}

function renderCurrentTrackInfo() {
    const track = state.current;
    if (!track) return;
    const artist = track.performer || t("np.unknown_artist");
    $("miniName").textContent = track.title;
    $("miniArtist").textContent = artist;
    $("npTitle").textContent = track.title;
    $("npArtist").textContent = artist;
    $("npArtist").classList.toggle("is-link", Boolean(track.performer) && !track.external);
    $("npDislike").hidden = state.context !== "radio";
    fillCover($("miniCover"), track);

    applyPlayerTheme(track);
    $("npCoverFallback").style.background = trackGradient(track);

    const img = $("npCoverImg");
    img.hidden = true;
    img.removeAttribute("src");
    const showImage = url => {
        if (!url || state.current?.id !== track.id) return;
        img.onload = () => { img.hidden = false; };
        img.onerror = () => { img.hidden = true; };
        img.src = url;
    };
    if (isDownloaded(track) && Offline.get(track.id)?.hasCover && (!state.online || !track.coverUrl)) {
        Offline.coverUrl(track.id).then(showImage);
    } else if (track.coverUrl && state.online) {
        showImage(track.coverUrl);
    }

    $("timeTotal").textContent = formatTime(track.duration || 0);
    updateFavButton();
    updateDownloadButton();
}

function renderPlayerNote() {
    const note = $("npNote");
    if (state.isLocalFile) note.textContent = t("note.local");
    else if (audio._offline) note.textContent = t("note.offline");
    else if (state.current) note.textContent = t("note.library");
    else note.textContent = "";
}

function openNowPlaying() {
    if (!state.current) return;
    const panel = $("nowPlaying");
    panel.hidden = false;
    requestAnimationFrame(() => panel.classList.add("open"));
    try {
        tg?.BackButton?.show();
    } catch { /* нет поддержки */ }
}

function closeNowPlaying() {
    const panel = $("nowPlaying");
    if (panel.hidden) return;
    panel.classList.remove("open");
    setTimeout(() => { if (!panel.classList.contains("open")) panel.hidden = true; }, 290);
    try { tg?.BackButton?.hide(); } catch { /* нет поддержки */ }
}

$("miniOpen").addEventListener("click", openNowPlaying);
$("npCollapse").addEventListener("click", closeNowPlaying);
try {
    tg?.BackButton?.onClick(() => {
        if (!$("sheet").hidden) closeSheet();
        else closeNowPlaying();
    });
} catch { /* нет поддержки */ }

$("npMore").addEventListener("click", () => {
    if (state.current && !state.isLocalFile) openTrackSheet(state.current, { context: "player" });
});

// ---------------------------------------------------------------------------
// Свой файл
// ---------------------------------------------------------------------------

$("audioFile").addEventListener("change", event => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (state.localObjectUrl) URL.revokeObjectURL(state.localObjectUrl);
    state.localObjectUrl = URL.createObjectURL(file);

    const track = {
        id: 0,
        title: file.name.replace(/\.[^.]+$/, ""),
        performer: t("np.local"),
        duration: 0,
        coverUrl: null
    };
    state.queue = [track];
    state.queueIndex = 0;
    state.current = track;
    state.isLocalFile = true;
    state.playToken++;

    renderCurrentTrackInfo();
    showMini();
    if (effectsActive()) ensureAudioChain();
    audio.src = state.localObjectUrl;
    audio._offline = false;
    audio.play().catch(() => {});
    renderPlayerNote();
    updatePlayState();
    event.target.value = "";
    openNowPlaying();
});

// ---------------------------------------------------------------------------
// Media Session (экран блокировки)
// ---------------------------------------------------------------------------

function updateMediaSession() {
    if (!("mediaSession" in navigator) || !state.current) return;
    registerMediaHandlers();
    const track = state.current;
    const artwork = track.coverUrl && state.online
        ? [{ src: track.coverUrl, sizes: "512x512" }]
        : [{ src: DEFAULT_COVER_URI, sizes: "512x512", type: "image/svg+xml" }];
    try {
        navigator.mediaSession.metadata = new MediaMetadata({
            title: track.title,
            artist: track.performer || "",
            album: "Bir oila",
            artwork
        });
    } catch { /* не критично */ }
}

function syncPositionState() {
    if (!("mediaSession" in navigator) || !navigator.mediaSession.setPositionState) return;
    if (!Number.isFinite(audio.duration) || audio.duration <= 0) return;
    try {
        navigator.mediaSession.setPositionState({
            duration: audio.duration,
            playbackRate: audio.playbackRate || 1,
            position: Math.min(audio.currentTime, audio.duration)
        });
    } catch { /* не критично */ }
}

// iOS решает, какие кнопки показать на экране блокировки (⏮⏭ или «±10 секунд»), в момент смены трека/метаданных,
// поэтому обработчики регистрируем заново при каждой смене трека и при запуске воспроизведения.
function registerMediaHandlers() {
    if (!("mediaSession" in navigator)) return;
    const handlers = {
        play: () => audio.play().catch(() => {}),
        pause: () => audio.pause(),
        previoustrack: () => prevTrack(),
        nexttrack: () => nextTrack(false),
        seekto: details => {
            if (details.seekTime !== undefined) audio.currentTime = details.seekTime;
        },
        // Намеренно null: «±10 секунд» вытесняют кнопки предыдущий/следующий трек. Перемотка — ползунком (seekto).
        seekbackward: null,
        seekforward: null
    };
    for (const [action, handler] of Object.entries(handlers)) {
        try { navigator.mediaSession.setActionHandler(action, handler); } catch { /* не поддерживается */ }
    }
}

registerMediaHandlers();
audio.addEventListener("play", registerMediaHandlers);

// ---------------------------------------------------------------------------
// Оплата Telegram Stars
// ---------------------------------------------------------------------------

async function waitForPaymentActivation() {
    for (let attempt = 0; attempt < 12; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 1500));
        try {
            const me = await api("/api/me");
            if (me.active) {
                setMe(me);
                return true;
            }
        } catch { /* пробуем ещё раз */ }
    }
    return false;
}

async function confirmPlanPurchase(planName, price) {
    return confirmDialog(
        t("sub.confirm.title"),
        t("sub.confirm.text", { plan: planName.toUpperCase(), price }),
        t("sub.confirm.ok")
    );
}

async function buyPlan(planName, price, button) {
    track("premium_plan_click");
    if (!tg?.initData || typeof tg.openInvoice !== "function") {
        showMessage(t("pay.opentg.title"), t("pay.opentg.text"));
        return;
    }
    if (!state.online) {
        toast(t("net.offline"));
        return;
    }
    if (!(await confirmPlanPurchase(planName, price))) return;

    button.disabled = true;
    try {
        const invoice = await api("/api/create-invoice", { plan: planName });
        if (!invoice.invoiceUrl) throw new Error(t("pay.invoice.fail"));
        tg.openInvoice(invoice.invoiceUrl, async status => {
            button.disabled = false;
            if (status === "paid") {
                haptic("medium");
                const activated = await waitForPaymentActivation();
                if (activated) showMessage(t("pay.accepted"), t("pay.accepted.text"));
                else showMessage(t("pay.checking"), t("pay.checking.text"));
                enforceEffectAccess();
                refreshOpenLists();
            } else if (status === "failed") {
                showMessage(t("pay.failed"), t("pay.failed.text"));
            }
        });
    } catch (error) {
        button.disabled = false;
        showMessage(t("pay.open.fail"), error.message || t("pay.invoice.fail"));
    }
}

for (const button of $$(".buy-btn")) {
    button.addEventListener("click", () => buyPlan(button.dataset.plan, button.dataset.price, button));
}

$("cancelSubscriptionBtn").addEventListener("click", async () => {
    const button = $("cancelSubscriptionBtn");
    const ok = await confirmDialog(t("sub.cancel.title"), t("sub.cancel.text"), t("sub.cancel.ok"));
    if (!ok) return;
    button.disabled = true;
    try {
        const result = await api("/api/cancel");
        showMessage(result.ok ? t("sub.cancel.done") : t("sub.cancel.nochange"), result.message || "");
        await loadMe();
    } catch (error) {
        showMessage(t("sub.cancel.fail"), error.message);
    } finally {
        button.disabled = false;
    }
});


// ---------------------------------------------------------------------------
// Ссылки на треки, реферальная ссылка, статистика
// ---------------------------------------------------------------------------

const trackLink = id => `https://t.me/${BOT_USERNAME}?startapp=t${id}`;
const refLink = () => `https://t.me/${BOT_USERNAME}?startapp=r${state.me?.userId || tg?.initDataUnsafe?.user?.id || ""}`;

function openTelegramShare(url, text) {
    const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`;
    if (tg?.openTelegramLink) tg.openTelegramLink(shareUrl);
    else window.open(shareUrl, "_blank", "noopener");
}

async function copyText(text) {
    try {
        await navigator.clipboard.writeText(text);
        toast(t("share.copied"));
    } catch {
        window.prompt("", text);
    }
}

function shareTrack(track) {
    if (!track) return;
    if (track.external) { openTelegramShare(track.pageUrl, track.title); return; }
    openTelegramShare(trackLink(track.id), t("share.text", { title: track.title, artist: track.performer || t("np.unknown_artist") }));
}
$("npShare").addEventListener("click", () => shareTrack(state.current));

// Открытие по ссылке t.me/bot/app?startapp=t<ID>
function startParam() {
    return tg?.initDataUnsafe?.start_param || new URLSearchParams(location.search).get("tgWebAppStartParam") || "";
}

async function openStartParam() {
    const shared = /^(p\d{1,12}_[A-Za-z0-9_-]{12})$/.exec(startParam());
    if (shared && state.online) { openSharedPlaylist(shared[1]); return; }
    const match = /^t(\d{1,12})$/.exec(startParam().split("_")[0] || "");
    if (!match || !state.online) return;
    try {
        const data = await api("/api/tracks", { ids: [Number(match[1])] });
        if (!data.tracks?.length) throw new Error(t("share.notfound"));
        playFromList(data.tracks, 0, "share");
        openNowPlaying();
    } catch (error) {
        toast(error.message || t("share.notfound"));
    }
}

function formatListening(seconds) {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    return t("stats.hm", { h, m });
}

function statTile(label, value, sub) {
    const tile = el("div", "stat-tile");
    tile.append(el("div", "stat-label", label), el("div", "stat-value", value));
    if (sub) tile.append(el("div", "stat-sub", sub));
    return tile;
}

async function loadStats() {
    if (!state.online || !tg?.initData) return;
    try {
        const s = await api("/api/stats");
        const grid = $("statsGrid");
        grid.replaceChildren();
        if (!s.plays) {
            grid.append(el("div", "growth-text", t("stats.empty")));
            return;
        }
        grid.append(
            statTile(t("stats.plays"), String(s.plays)),
            statTile(t("stats.time"), formatListening(s.seconds)),
            statTile(t("stats.top_track"), s.topTrack?.title || "—", s.topTrack ? t("stats.times", { n: s.topTrack.plays }) : ""),
            statTile(t("stats.top_artist"), s.topArtist?.name || "—", s.topArtist ? t("stats.times", { n: s.topArtist.plays }) : "")
        );
    } catch { /* не критично */ }
}

// Приглашения живут во вкладке «Семья»; на странице Premium — только короткая подсказка со ссылкой туда.
function loadReferral() {
    $("refDesc").textContent = t("ref.short", { days: 15 });
}

$("refGoFamily").addEventListener("click", () => showView("family"));

// ---------------------------------------------------------------------------
// Вкладка «Семья»: серия дней, приглашение друзей
// ---------------------------------------------------------------------------

let streakBusy = false;

function renderStreak(streak) {
    const filled = streak.current === 0 ? 0 : (streak.current % streak.goal === 0 ? streak.goal : streak.current % streak.goal);
    $("streakCount").textContent = t("streak.days", { n: streak.current });
    const dots = $("streakDots");
    dots.replaceChildren();
    for (let i = 1; i <= streak.goal; i++) dots.append(el("span", `streak-dot${i <= filled ? " on" : ""}`, i === streak.goal ? "🎁" : ""));
    const left = streak.goal - (streak.current % streak.goal);
    $("streakHint").textContent = streak.canClaim ? t("streak.ready", { days: streak.rewardDays }) : t("streak.hint", { left: streak.current === 0 ? streak.goal : left, days: streak.rewardDays });
    const button = $("streakClaim");
    button.hidden = !streak.canClaim;
    button.textContent = t("streak.claim", { days: streak.rewardDays });
}

async function loadFamily() {
    $("familyLink").value = refLink();
    $("familyInviteText").textContent = t("family.invite.text", { days: 15 });
    if (!state.online || !tg?.initData) return;
    try {
        const data = await api("/api/family");
        renderStreak(data.streak);
        $("familyInviteText").textContent = t("family.invite.text", { days: data.referral.rewardDays });
        $("familyStats").textContent = t("ref.stats", { n: data.referral.invited, p: data.referral.pending, d: data.referral.rewardedDays });
    } catch { /* не критично */ }
}




// ---------------------------------------------------------------------------
// «Мой год»: итоги в виде историй + картинка для сторис
// ---------------------------------------------------------------------------

const yearState = { data: null, index: 0, slides: [], busy: false };

// До конца января показываем прошлый год; предложение — с 15 декабря по 31 января.
function yearInfo() {
    const now = new Date();
    const month = now.getMonth();
    const day = now.getDate();
    const show = (month === 11 && day >= 15) || month === 0;
    return { show, year: month === 0 ? now.getFullYear() - 1 : now.getFullYear() };
}

function renderYearEntry() {
    const { show, year } = yearInfo();
    $("yearBanner").hidden = !show;
    $("yearCard").hidden = !show;
    $("yearBanner").textContent = t("year.banner", { year });
    $("yearCardTitle").textContent = t("year.card.title", { year });
}

function yearPersona(hoursUtc) {
    const offset = -new Date().getTimezoneOffset() / 60;
    const local = Array(24).fill(0);
    hoursUtc.forEach((n, h) => { local[(((h + Math.round(offset)) % 24) + 24) % 24] += n; });
    const sum = range => range.reduce((a, h) => a + local[h], 0);
    const groups = {
        night: sum([22, 23, 0, 1, 2, 3, 4]),
        morning: sum([5, 6, 7, 8, 9, 10, 11]),
        day: sum([12, 13, 14, 15, 16, 17]),
        evening: sum([18, 19, 20, 21]),
    };
    const key = Object.keys(groups).sort((a, b) => groups[b] - groups[a])[0];
    const peak = local.indexOf(Math.max(...local));
    const emoji = { night: "🦉", morning: "🌅", day: "☀️", evening: "🌆" }[key];
    return { key, emoji, peak };
}

function yearSlides(d) {
    const persona = yearPersona(d.hoursUtc);
    const slide = (cls, ...nodes) => { const box = el("div", `yv-content ${cls}`); box.append(...nodes); return box; };
    const hours = Math.floor(d.minutes / 60);
    const list = el("ol", "yv-list");
    d.topTracks.forEach(track => {
        const li = el("li");
        li.append(el("b", "", track.title), el("span", "", track.performer || ""));
        list.append(li);
    });
    const slides = [
        slide("s1", el("div", "yv-emoji", "🎧"), el("div", "yv-title", t("year.s1.title", { year: d.year })), el("div", "yv-sub", t("year.s1.sub", { plays: d.plays }))),
        slide("s2", el("div", "yv-big", String(d.minutes)), el("div", "yv-label", t("year.s2.label")),
            el("div", "yv-sub", `≈ ${hours} ${lang === "ru" ? "ч" : lang === "uz" ? "soat" : "h"} · ${t("year.s2.days", { days: d.activeDays })}`),
            ...(d.topPercent ? [el("div", "yv-badge", t("year.s2.top", { p: d.topPercent }))] : [])),
    ];
    if (d.topArtists[0]) slides.push(slide("s3", el("div", "yv-label", t("year.s3.label")), el("div", "yv-artist", d.topArtists[0].name), el("div", "yv-sub", t("year.s3.plays", { n: d.topArtists[0].plays }))));
    if (d.topTracks.length) slides.push(slide("s4", el("div", "yv-label", t("year.s4.label")), list));
    slides.push(slide("s5", el("div", "yv-emoji", persona.emoji), el("div", "yv-label", t("year.s5.label")), el("div", "yv-title", t(`year.p.${persona.key}`)), el("div", "yv-sub", t("year.s5.peak", { h: persona.peak }))));
    const share = slide("s6");
    share.dataset.share = "1";
    slides.push(share);
    return slides;
}

function drawYearCard(d) {
    const canvas = document.createElement("canvas");
    canvas.width = 720; canvas.height = 1280;
    const c = canvas.getContext("2d");
    c.scale(2 / 3, 2 / 3); // рисуем в координатах 1080×1920
    const g = c.createLinearGradient(0, 0, 1080, 1920);
    g.addColorStop(0, "#5b2a86"); g.addColorStop(0.55, "#2a2f7a"); g.addColorStop(1, "#0f1b3d");
    c.fillStyle = g; c.fillRect(0, 0, 1080, 1920);
    const glow = c.createRadialGradient(840, 300, 40, 840, 300, 700);
    glow.addColorStop(0, "rgba(255,120,160,0.45)"); glow.addColorStop(1, "rgba(255,120,160,0)");
    c.fillStyle = glow; c.fillRect(0, 0, 1080, 1920);
    const fit = (text, font, maxWidth) => {
        c.font = font;
        let out = String(text);
        while (out.length > 3 && c.measureText(out).width > maxWidth) out = out.slice(0, -2);
        return out === String(text) ? out : `${out.trimEnd()}…`;
    };
    c.textAlign = "left"; c.fillStyle = "#fff";
    c.font = "700 54px system-ui, sans-serif"; c.fillText(`🎧 ${t("year.s1.title", { year: d.year })}`, 80, 190);
    c.font = "800 300px system-ui, sans-serif"; c.fillText(String(d.minutes), 70, 560);
    c.font = "600 56px system-ui, sans-serif"; c.fillStyle = "rgba(255,255,255,0.85)"; c.fillText(t("year.s2.label"), 80, 650);
    if (d.topPercent) { c.fillStyle = "#ffd36b"; c.font = "700 46px system-ui, sans-serif"; c.fillText(fit(t("year.s2.top", { p: d.topPercent }), "700 46px system-ui, sans-serif", 920), 80, 735); }
    c.fillStyle = "rgba(255,255,255,0.65)"; c.font = "600 44px system-ui, sans-serif"; c.fillText(t("year.s3.label"), 80, 900);
    c.fillStyle = "#fff"; c.font = "800 84px system-ui, sans-serif";
    c.fillText(fit(d.topArtists[0]?.name || "—", "800 84px system-ui, sans-serif", 920), 80, 1000);
    c.fillStyle = "rgba(255,255,255,0.65)"; c.font = "600 44px system-ui, sans-serif"; c.fillText(t("year.s4.label"), 80, 1160);
    d.topTracks.slice(0, 5).forEach((track, i) => {
        c.fillStyle = "#fff"; c.font = "700 52px system-ui, sans-serif";
        c.fillText(`${i + 1}  ${fit(track.title, "700 52px system-ui, sans-serif", 880)}`, 80, 1250 + i * 96);
        c.fillStyle = "rgba(255,255,255,0.6)"; c.font = "500 38px system-ui, sans-serif";
        c.fillText(fit(track.performer || "", "500 38px system-ui, sans-serif", 860), 140, 1292 + i * 96);
    });
    const persona = yearPersona(d.hoursUtc);
    c.fillStyle = "#fff"; c.font = "700 56px system-ui, sans-serif";
    c.fillText(`${persona.emoji} ${t(`year.p.${persona.key}`)}`, 80, 1770);
    c.fillStyle = "rgba(255,255,255,0.7)"; c.font = "600 40px system-ui, sans-serif"; c.fillText(t("year.footer"), 80, 1850);
    return canvas;
}

async function shareYear(mode) {
    const d = yearState.data;
    if (!d || yearState.busy) return;
    const artist = d.topArtists[0]?.name || "—";
    const text = t("year.share.text", { year: d.year, minutes: d.minutes, artist });
    const link = refLink();
    if (mode === "friend") { openTelegramShare(link, text); return; }
    yearState.busy = true;
    try {
        if (typeof tg?.shareToStory !== "function") { openTelegramShare(link, text); return; }
        const png = drawYearCard(d).toDataURL("image/jpeg", 0.9);
        const { url } = await api("/api/year/image", { png });
        tg.shareToStory(url, { text: "@VkMuzicXbot" });
    } catch {
        toast(t("year.err"));
        openTelegramShare(link, text);
    } finally {
        yearState.busy = false;
    }
}

function yearShow(index) {
    const box = $("yvSlide");
    const slides = yearState.slides;
    yearState.index = Math.max(0, Math.min(slides.length - 1, index));
    const node = slides[yearState.index];
    if (node.dataset.share && !node.childElementCount) {
        const preview = drawYearCard(yearState.data);
        preview.className = "yv-preview";
        const row = el("div", "yv-actions");
        const story = el("button", "primary-btn", t("year.share.story"));
        const friend = el("button", "ghost-btn", t("year.share.friend"));
        story.type = friend.type = "button";
        story.addEventListener("click", event => { event.stopPropagation(); shareYear("story"); });
        friend.addEventListener("click", event => { event.stopPropagation(); shareYear("friend"); });
        row.append(story, friend);
        node.append(preview, row);
    }
    box.replaceChildren(node);
    node.classList.remove("in"); void node.offsetWidth; node.classList.add("in");
    [...$("yvProgress").children].forEach((bar, i) => bar.classList.toggle("done", i <= yearState.index));
    haptic("light");
}

async function openYear() {
    if (!tg?.initData || !state.online) { toast(t("net.offline")); return; }
    track("year_open");
    $("yearView").hidden = false;
    $("yvSlide").replaceChildren(el("div", "yv-content s1", el("div", "yv-emoji", "🎧")));
    $("yvProgress").replaceChildren();
    try {
        const d = await api("/api/year");
        yearState.data = d;
        if (!d.ready) {
            yearState.slides = [el("div", "yv-content s1", el("div", "yv-emoji", "🎧"), el("div", "yv-sub", t("year.empty")))];
        } else {
            yearState.slides = yearSlides(d);
        }
        $("yvProgress").replaceChildren(...yearState.slides.map(() => el("i")));
        yearShow(0);
    } catch (error) {
        $("yearView").hidden = true;
        toast(error.message);
    }
}

$("yearOpen").addEventListener("click", openYear);
$("yearBanner").addEventListener("click", openYear);
$("yvClose").addEventListener("click", () => { $("yearView").hidden = true; });
$("yvNext").addEventListener("click", () => yearShow(yearState.index + 1));
$("yvPrev").addEventListener("click", () => yearShow(yearState.index - 1));
renderYearEntry();

// ---------------------------------------------------------------------------
// Как купить Stars (для тех, у кого нет оплаты картой напрямую)
// ---------------------------------------------------------------------------

function openStarsHelp() {
    const body = el("div", "stars-help");
    for (const key of ["stars.step1", "stars.step2", "stars.step3", "stars.step4"]) body.append(el("p", "sheet-text", t(key)));
    body.append(el("p", "gift-note", t("stars.warn")));
    const open = el("button", "primary-btn", t("stars.open"));
    open.type = "button";
    open.addEventListener("click", () => {
        const url = "https://t.me/PremiumBot";
        if (tg?.openTelegramLink) tg.openTelegramLink(url); else window.open(url, "_blank", "noopener");
    });
    body.append(open);
    openSheet({ head: sheetHead(t("stars.title")), body });
}
$("starsHelp").addEventListener("click", openStarsHelp);

// ---------------------------------------------------------------------------
// Таймер сна
// ---------------------------------------------------------------------------

const sleep = { until: 0, endOfTrack: false, timer: null, volume: null };

function sleepActive() { return sleep.until > 0 || sleep.endOfTrack; }

function sleepRender() {
    $("npSleep").classList.toggle("on", sleepActive());
}

function sleepStop(announce) {
    clearInterval(sleep.timer);
    sleep.timer = null;
    sleep.until = 0;
    sleep.endOfTrack = false;
    if (sleep.volume !== null) { audio.volume = sleep.volume; sleep.volume = null; }
    sleepRender();
    if (announce) toast(t("sleep.cancelled"));
}

function sleepFire() {
    audio.pause();
    sleepStop(false);
}

function sleepTick() {
    const left = sleep.until - Date.now();
    if (left <= 0) { sleepFire(); return; }
    // Последние 20 секунд плавно убавляем громкость (на iPhone громкость программно не меняется — тогда просто остановим).
    if (left < 20_000) {
        if (sleep.volume === null) sleep.volume = audio.volume;
        audio.volume = Math.max(0, sleep.volume * (left / 20_000));
    }
}

function sleepSet(minutes) {
    sleepStop(false);
    sleep.until = Date.now() + minutes * 60_000;
    sleep.timer = setInterval(sleepTick, 1000);
    sleepRender();
    toast(t("sleep.set", { n: minutes }));
}

function sleepSetEnd() {
    sleepStop(false);
    sleep.endOfTrack = true;
    sleepRender();
    toast(t("sleep.set.end"));
}

// Вызывается из обработчика ended: true — трек был последним по таймеру.
function sleepOnEnded() {
    if (!sleep.endOfTrack) return false;
    sleepStop(false);
    return true;
}

$("npSleep").addEventListener("click", () => {
    const body = el("div");
    const list = el("div", "sleep-list");
    for (const n of [10, 20, 30, 45, 60]) {
        const b = el("button", "action-row", t("sleep.m", { n }));
        b.type = "button";
        b.addEventListener("click", () => { closeSheet(); sleepSet(n); });
        list.append(b);
    }
    const end = el("button", "action-row", t("sleep.end"));
    end.type = "button";
    end.addEventListener("click", () => { closeSheet(); sleepSetEnd(); });
    list.append(end);
    if (sleepActive()) {
        const off = el("button", "action-row danger", t("sleep.off"));
        off.type = "button";
        off.addEventListener("click", () => { closeSheet(); sleepStop(true); });
        list.append(off);
    }
    body.append(list);
    const sub = sleep.until ? t("sleep.left", { n: Math.max(1, Math.ceil((sleep.until - Date.now()) / 60_000)) }) : "";
    openSheet({ head: sheetHead(t("sleep.title"), sub), body });
});

// ---------------------------------------------------------------------------
// Подарки: Premium другу и стикеры (только Telegram Stars)
// ---------------------------------------------------------------------------

const gifts = { catalog: null, mine: [], busy: false, viewing: null };
const giftName = code => t(`gift.n.${code}`);

function renderFamilyDot() {
    $("familyDot").hidden = !(state.me?.newGifts > 0);
}

function giftTile(code, emoji, stars, { isNew = false, label } = {}) {
    const tile = el("button", `gift-tile${isNew ? " new" : ""}`);
    tile.type = "button";
    tile.append(el("span", "g-emoji", emoji), el("span", "g-name", label || giftName(code)));
    if (stars) tile.append(el("span", "g-price", `${stars} ⭐`));
    return tile;
}

async function loadGifts() {
    if (!state.online || !tg?.initData) { renderGiftGrid(); return; }
    try {
        const data = await api("/api/gifts");
        gifts.catalog = { stickers: data.stickers, premium: data.premium };
        gifts.mine = data.gifts || [];
    } catch { /* не критично */ }
    renderGiftGrid();
}

function renderGiftGrid() {
    const grid = $("giftGrid");
    grid.replaceChildren();
    if (!gifts.mine.length) { grid.append(el("div", "gift-empty", t("gift.mine.empty"))); return; }
    for (const gift of gifts.mine) {
        const tile = giftTile(gift.code, gift.emoji, 0, { isNew: !gift.seen });
        tile.addEventListener("click", () => openGiftViewer(gift));
        grid.append(tile);
    }
}

function openGiftViewer(gift) {
    gifts.viewing = gift;
    $("gvEmoji").textContent = gift.emoji;
    $("gvName").textContent = giftName(gift.code);
    $("gvFrom").textContent = gift.from ? t("gift.from", { name: gift.from }) : "";
    $("gvMsg").textContent = gift.message ? `«${gift.message}»` : "";
    $("gvUser").value = "";
    $("giftViewer").hidden = false;
    haptic("light");
    if (!gift.seen) {
        gift.seen = true;
        api("/api/gift/seen").then(() => { if (state.me) { state.me.newGifts = 0; renderFamilyDot(); } renderGiftGrid(); }).catch(() => {});
    }
}

$("gvEmoji").addEventListener("click", () => {
    const node = $("gvEmoji");
    node.classList.remove("spin");
    void node.offsetWidth;
    node.classList.add("spin");
    haptic("light");
});
$("gvClose").addEventListener("click", () => { $("giftViewer").hidden = true; gifts.viewing = null; });
$("giftViewer").addEventListener("click", event => { if (event.target === $("giftViewer")) $("gvClose").click(); });
$("gvPass").addEventListener("click", async () => {
    const gift = gifts.viewing;
    const username = $("gvUser").value.trim();
    if (!gift || !username || gifts.busy) return;
    if (!(await confirmDialog(t("gift.pass"), t("gift.pass.confirm"), t("gift.pass.go")))) return;
    gifts.busy = true;
    try {
        const result = await api("/api/gift/transfer", { giftId: gift.id, username });
        $("gvClose").click();
        toast(t("gift.pass.ok", { to: result.to }));
        haptic("medium");
        loadGifts();
    } catch (error) {
        toast(error.message);
    } finally {
        gifts.busy = false;
    }
});

function openGiftSheet() {
    if (!gifts.catalog) {
        gifts.catalog = {
            stickers: [["heart", "💖", 5], ["rose", "🌹", 5], ["bear", "🧸", 10], ["choco", "🍫", 10], ["cake", "🎂", 25], ["bouquet", "💐", 25], ["box", "🎁", 50], ["champagne", "🍾", 50], ["cup", "🏆", 100], ["car", "🚗", 100], ["gem", "💎", 250], ["crown", "👑", 250], ["rocket", "🚀", 250]]
                .map(([code, emoji, stars]) => ({ code, emoji, stars })),
            premium: [7, 30, 90].map(days => ({ days, stars: state.me?.packs?.[days]?.stars || 0 })),
        };
    }
    let tab = "stickers";
    const body = el("div");
    const render = () => {
        body.replaceChildren();
        const tabs = el("div", "gift-tabs");
        for (const key of ["stickers", "premium"]) {
            const b = el("button", tab === key ? "on" : "", t(`gift.tab.${key}`));
            b.type = "button";
            b.addEventListener("click", () => { tab = key; render(); });
            tabs.append(b);
        }
        const grid = el("div", "gift-grid");
        if (tab === "stickers") {
            for (const g of gifts.catalog.stickers) {
                const tile = giftTile(g.code, g.emoji, g.stars);
                tile.addEventListener("click", () => chooseStep({ kind: "sticker", item: g.code, emoji: g.emoji, stars: g.stars, label: giftName(g.code) }));
                grid.append(tile);
            }
        } else {
            for (const p of gifts.catalog.premium) {
                if (!p.stars) continue;
                const tile = giftTile("", "⭐", p.stars, { label: t("gift.premium.days", { days: p.days }) });
                tile.addEventListener("click", () => chooseStep({ kind: "premium", item: p.days, emoji: "⭐", stars: p.stars, label: t("gift.premium.days", { days: p.days }) }));
                grid.append(tile);
            }
        }
        body.append(tabs, grid);
    };
    const chooseStep = choice => {
        body.replaceChildren();
        const form = el("div", "gift-form");
        const chosen = el("div", "gift-chosen");
        chosen.append(el("span", "g-emoji", choice.emoji), el("span", "", `${choice.label} · ${choice.stars} ⭐`));
        const user = el("input");
        user.type = "text"; user.autocomplete = "off"; user.autocapitalize = "off"; user.placeholder = t("gift.username.ph");
        const hint = el("div", "gift-hint");
        const msg = el("input");
        msg.type = "text"; msg.maxLength = 120; msg.placeholder = t("gift.msg.ph");
        const pay = el("button", "primary-btn", t("gift.pay", { stars: choice.stars }));
        pay.type = "button";
        const back = el("button", "ghost-btn small", t("gift.back"));
        back.type = "button";
        back.addEventListener("click", render);
        form.append(chosen, user, hint, msg, pay, el("div", "gift-note", t("gift.note")), back);
        body.append(form);
        let timer = null;
        user.addEventListener("input", () => {
            clearTimeout(timer);
            hint.textContent = "";
            const name = user.value.trim();
            if (!name) return;
            timer = setTimeout(async () => {
                try {
                    const r = await api("/api/gift/lookup", { username: name });
                    hint.textContent = !r.valid ? t("gift.username.bad") : r.found ? t("gift.username.found", { name: r.name }) : t("gift.username.unknown");
                } catch { /* без подсказки */ }
            }, 350);
        });
        pay.addEventListener("click", async () => {
            if (gifts.busy) return;
            if (!tg?.initData || typeof tg.openInvoice !== "function") { showMessage(t("pay.opentg.title"), t("gift.opentg")); return; }
            if (!state.online) { toast(t("net.offline")); return; }
            if (!user.value.trim()) { hint.textContent = t("gift.username.bad"); return; }
            gifts.busy = true; pay.disabled = true;
            try {
                const invoice = await api("/api/gift/invoice", { kind: choice.kind, item: choice.item, username: user.value.trim(), message: msg.value });
                if (!invoice.invoiceUrl) throw new Error(t("pay.invoice.fail"));
                tg.openInvoice(invoice.invoiceUrl, status => {
                    gifts.busy = false; pay.disabled = false;
                    if (status === "paid") { haptic("medium"); closeSheet(); showMessage(t("gift.paid.title"), t("gift.paid.text")); }
                    else if (status === "failed") showMessage(t("pay.failed"), t("pay.failed.text"));
                });
            } catch (error) {
                gifts.busy = false; pay.disabled = false;
                toast(error.message || t("pay.invoice.fail"));
            }
        });
    };
    render();
    openSheet({ head: sheetHead(t("family.gift.title")), body });
}
$("giftSend").addEventListener("click", openGiftSheet);

$("streakClaim").addEventListener("click", async () => {
    if (streakBusy) return;
    streakBusy = true;
    try {
        const result = await api("/api/streak/claim");
        if (result.granted) { haptic("medium"); toast(t("streak.toast", { days: result.days })); loadMe(); }
        renderStreak(result);
    } catch (error) {
        toast(error.message);
    } finally {
        streakBusy = false;
    }
});
$("familyShare").addEventListener("click", () => { track("invite_share"); openTelegramShare(refLink(), t("ref.text")); });
$("familyCopy").addEventListener("click", () => copyText(refLink()));

// Учёт времени прослушивания (для статистики): отправляем пачками и при паузе/смене трека.
let listenPending = 0;
let listenTrackId = null;
let listenLastTime = null;

function flushListen() {
    const seconds = Math.round(listenPending);
    const trackId = listenTrackId;
    if (!seconds || typeof trackId !== "number" || !state.online || !tg?.initData || state.isLocalFile) return;
    listenPending = 0;
    api("/api/listen", { trackId, seconds }).catch(() => { listenPending += seconds; });
}

audio.addEventListener("timeupdate", () => {
    const id = state.current?.id;
    if (!id || audio.paused) { listenLastTime = null; return; }
    if (listenTrackId !== id) { flushListen(); listenTrackId = id; listenPending = 0; listenLastTime = null; }
    const now = audio.currentTime;
    if (listenLastTime !== null) {
        const delta = now - listenLastTime;
        if (delta > 0 && delta < 2.5) listenPending += delta;
    }
    listenLastTime = now;
    if (listenPending >= 30) flushListen();
});
audio.addEventListener("pause", () => { listenLastTime = null; flushListen(); });
audio.addEventListener("ended", () => { listenLastTime = null; flushListen(); });
document.addEventListener("visibilitychange", () => { if (document.hidden) flushListen(); });

// ---------------------------------------------------------------------------
// Реклама за вознаграждение (Adsgram) и собственные баннеры
// ---------------------------------------------------------------------------

let adsInfo = null;
let adController = null;
let adsBusy = false;

function loadAdsSdk(provider) {
    if (provider === "cleanads" ? window.CleanAds : window.Adsgram) return Promise.resolve();
    return new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = provider === "cleanads" ? "https://api.cleanads.ai/sdk/v1.js" : "https://sad.adsgram.ai/js/sad.min.js";
        script.async = true;
        script.onload = resolve;
        script.onerror = () => reject(new Error("sdk"));
        document.head.appendChild(script);
    });
}

function renderAds() {
    const card = $("adsCard");
    const info = adsInfo;
    card.hidden = !(info && info.enabled);
    if (card.hidden) return;
    $("adsDesc").textContent = t("ads.desc", { goal: info.goal, days: info.rewardDays });
    $("adsFill").style.width = `${Math.round((info.done / info.goal) * 100)}%`;
    $("adsCount").textContent = info.rewardedToday ? t("ads.done") : `${info.done} / ${info.goal}`;
    $("adsBtn").disabled = adsBusy || info.rewardedToday;
    $("adsBtn").hidden = info.rewardedToday;
}

async function loadAdsStatus() {
    if (!state.online || !tg?.initData) return;
    try {
        adsInfo = await api("/api/ads/status");
        renderAds();
    } catch { /* не критично */ }
}

async function watchRewardedAd() {
    if (adsBusy || !adsInfo?.enabled) return;
    adsBusy = true;
    renderAds();
    try {
        await loadAdsSdk(adsInfo.provider);
        if (adsInfo.provider === "cleanads") {
            // CleanAds: show() завершается только после полного просмотра; closed_early и др. — ошибка без награды.
            adController = adController || window.CleanAds.init({
                placementId: adsInfo.placementId,
                userId: String(state.me?.userId || tg?.initDataUnsafe?.user?.id || ""),
                test: Boolean(adsInfo.test)
            });
        } else {
            adController = adController || window.Adsgram.init({ blockId: String(adsInfo.blockId) });
        }
        const started = await api("/api/ads/start");
        await adController.show();
        let result = await api("/api/ads/complete", { viewId: started.viewId });
        for (let attempt = 0; result.pending && attempt < 10; attempt++) {
            $("adsCount").textContent = t("ads.pending");
            await new Promise(resolve => setTimeout(resolve, 1500));
            result = await api("/api/ads/complete", { viewId: started.viewId });
        }
        adsInfo = result;
        if (result.rewardedToday && result.counted) {
            haptic("medium");
            toast(t("ads.reward", { days: result.rewardDays }));
            loadMe();
        }
    } catch (error) {
        const message = error instanceof ApiError ? error.message : t("ads.failed");
        if (error?.reason === "closed_early") haptic("light");
        toast(message);
    } finally {
        adsBusy = false;
        renderAds();
    }
}
$("adsBtn").addEventListener("click", watchRewardedAd);

let cleanBannerMounted = false;

async function renderCleanBanner() {
    const box = $("cleanBanner");
    const id = state.me?.bannerPlacementId;
    box.hidden = !id || plan() !== "free" || !state.online;
    if (box.hidden || cleanBannerMounted) return;
    try {
        await loadAdsSdk("cleanads");
        window.CleanAds.banner({ placementId: id, container: $("cleanBannerSlot") });
        cleanBannerMounted = true;
    } catch {
        box.hidden = true; // реклама не загрузилась — приложение работает как обычно
    }
}

async function loadAdBanner() {
    renderCleanBanner();
    const banner = $("adBanner");
    banner.hidden = true;
    if (!state.online || !tg?.initData || plan() !== "free") return;
    try {
        const { ad } = await api("/api/ads/feed");
        if (!ad) return;
        const media = $("adMedia2");
        media.replaceChildren();
        if (ad.kind === "video") {
            const video = el("video");
            video.src = ad.mediaUrl;
            video.muted = true;
            video.loop = true;
            video.autoplay = true;
            video.playsInline = true;
            media.appendChild(video);
        } else {
            const img = el("img");
            img.alt = "";
            img.src = ad.mediaUrl;
            media.appendChild(img);
        }
        $("adBannerTitle").textContent = ad.title || "";
        if (ad.linkUrl) {
            banner.href = ad.linkUrl;
            banner.onclick = () => { api("/api/ads/event", { id: ad.id, type: "click" }).catch(() => {}); };
        } else {
            banner.removeAttribute("href");
            banner.onclick = null;
        }
        banner.hidden = false;
    } catch { /* не критично */ }
}

// ---------------------------------------------------------------------------
// Пакеты Premium 7 / 30 / 90 дней
// ---------------------------------------------------------------------------

function renderPackPrices() {
    const packs = state.me?.packs || { 7: { stars: 89 }, 30: { stars: 199 }, 90: { stars: 749 } };
    const first = state.me?.firstOffer?.[7];
    $("pack7").textContent = first ? t("packs.first", { stars: first }) : t("packs.buy", { stars: packs[7].stars });
    $("pack30").textContent = t("packs.buy", { stars: packs[30].stars });
    $("pack90").textContent = t("packs.buy", { stars: packs[90].stars });
    $("pack7").dataset.price = first || packs[7].stars;
    $("pack90").dataset.price = packs[90].stars;
}

async function buyPack(button) {
    track("premium_plan_click");
    if (!tg?.initData || typeof tg.openInvoice !== "function") {
        showMessage(t("pay.opentg.title"), t("pay.opentg.text"));
        return;
    }
    if (!state.online) { toast(t("net.offline")); return; }
    const days = Number(button.dataset.days);
    const stars = button.dataset.price;
    if (!(await confirmDialog(t("sub.confirm.title"), t("packs.confirm", { days, stars }), t("sub.confirm.ok")))) return;
    button.disabled = true;
    try {
        const invoice = await api("/api/pack-invoice", { days });
        if (!invoice.invoiceUrl) throw new Error(t("pay.invoice.fail"));
        tg.openInvoice(invoice.invoiceUrl, async status => {
            button.disabled = false;
            if (status === "paid") {
                haptic("medium");
                const before = state.me?.bonusUntil || 0;
                for (let attempt = 0; attempt < 12; attempt++) {
                    await new Promise(resolve => setTimeout(resolve, 1500));
                    try {
                        const me = await api("/api/me");
                        if ((me.bonusUntil || 0) > before) { setMe(me); break; }
                    } catch { /* повтор */ }
                }
                showMessage(t("pay.accepted"), t("pay.accepted.text"));
                enforceEffectAccess();
                refreshOpenLists();
            } else if (status === "failed") {
                showMessage(t("pay.failed"), t("pay.failed.text"));
            }
        });
    } catch (error) {
        button.disabled = false;
        showMessage(t("pay.open.fail"), error.message || t("pay.invoice.fail"));
    }
}
for (const button of $$("#packs [data-days]")) button.addEventListener("click", () => buyPack(button));
$("pack30").addEventListener("click", () => buyPlan("premium", $("pack30").dataset.price, $("pack30")));

function renderGrowthFromMe() {
    renderPackPrices();
    $("adminOpenBtn").hidden = !state.me?.isAdmin;
}

function loadGrowth() {
    renderGrowthFromMe();
    loadStats();
    loadRecap();
    loadReferral();
    loadAdsStatus();
}

$("adminOpenBtn").addEventListener("click", () => showView("admin"));

// ---------------------------------------------------------------------------
// Панель администратора
// ---------------------------------------------------------------------------

const fmt = n => Number(n || 0).toLocaleString(lang);

async function loadAdmin() {
    if (!state.me?.isAdmin || !state.online) return;
    try {
        const [s, premium, ads, requests, payments, trends] = await Promise.all([api("/api/admin/stats"), api("/api/admin/premium"), api("/api/admin/ads"), api("/api/admin/requests"), api("/api/admin/payments"), api("/api/admin/trends")]);
        const box = $("adminStats");
        box.replaceChildren(
            statTile(t("admin.users"), fmt(s.users.total)),
            statTile(t("admin.users.new"), fmt(s.users.new7d)),
            statTile(t("admin.users.active"), fmt(s.users.activeToday)),
            statTile(t("admin.premium"), fmt(s.premium.paidPremium)),
            statTile(t("admin.pro"), fmt(s.premium.paidPro)),
            statTile(t("admin.bonus"), fmt(s.premium.bonus)),
            statTile(t("admin.revenue"), `⭐ ${fmt(s.revenue.stars)}`),
            statTile(t("admin.revenue30"), `⭐ ${fmt(s.revenue.stars30d)}`),
            statTile(t("admin.tracks"), fmt(s.content.tracks)),
            statTile(t("admin.plays"), `${fmt(s.content.plays)} / ${fmt(s.content.plays7d)}`),
            statTile(t("admin.pending"), fmt(s.content.pendingSubmissions)),
            statTile(t("admin.refs"), `${fmt(s.referrals.qualified)} / ${fmt(s.referrals.total)}`),
            statTile(t("admin.rewarded"), `${fmt(s.rewardedAds.today)} / ${fmt(s.rewardedAds.total)}`),
            statTile(t("admin.inhouse"), `${fmt(s.inhouseAds.impressions)} / ${fmt(s.inhouseAds.clicks)}`)
        );
        renderAdminTrends(trends);
        renderAdminPremium(premium.users);
        renderAdminRequests(requests.requests);
        renderAdminPayments(payments.payments);
        renderAdminAds(ads.ads);
    } catch (error) {
        toast(error.message);
    }
}

function renderAdminTrends(data) {
    const box = $("adminTrends");
    box.replaceChildren();
    const max = Math.max(1, ...data.series.map(x => x.active));
    const chart = el("div", "trend-chart");
    for (const point of data.series) {
        const bar = el("div", "trend-col");
        const fill = el("div", "trend-bar");
        fill.style.height = `${Math.max(3, Math.round((point.active / max) * 100))}%`;
        bar.title = `${point.active} · +${point.fresh}`;
        bar.append(el("span", "trend-num", String(point.active)), fill);
        chart.append(bar);
    }
    box.append(el("div", "stat-label", t("admin.trends.dau")), chart);
    const f = data.funnel;
    const funnel = [
        [t("admin.funnel.view"), f.premiumView], [t("admin.funnel.sheet"), f.premiumSheet],
        [t("admin.funnel.click"), f.planClick], [t("admin.funnel.paid"), f.paid],
        [t("admin.funnel.invite"), f.inviteShare], [t("admin.funnel.family"), f.familyView],
        [t("admin.funnel.errors"), f.clientErrors || 0]
    ];
    if (data.retention) {
        box.append(el("div", "stat-label trend-gap", t("admin.trends.retention")));
        for (const k of ["d1", "d7", "d30"]) {
            const r = data.retention[k];
            const row = el("div", "admin-row");
            row.append(el("span", "admin-name", k.toUpperCase()), el("span", "admin-meta", r.rate === null ? "—" : `${r.rate}% (${r.kept}/${r.n})`));
            box.append(row);
        }
    }
    box.append(el("div", "stat-label trend-gap", t("admin.trends.funnel")));
    for (const [label, value] of funnel) {
        const row = el("div", "admin-row");
        row.append(el("span", "admin-name", label), el("span", "admin-meta", fmt(value)));
        box.append(row);
    }
    const list = (title, items, name, meta) => {
        box.append(el("div", "stat-label trend-gap", title));
        if (!items.length) { box.append(el("div", "growth-text", t("admin.none"))); return; }
        for (const item of items) {
            const row = el("div", "admin-row");
            row.append(el("span", "admin-name", name(item)), el("span", "admin-meta", meta(item)));
            box.append(row);
        }
    };
    list(t("admin.trends.tracks"), data.topTracks, x => `${x.title}${x.performer ? ` — ${x.performer}` : ""}`, x => fmt(x.plays));
    list(t("admin.trends.artists"), data.topArtists, x => x.name, x => fmt(x.plays));
    list(t("admin.trends.missed"), data.missed, x => x.query, x => fmt(x.count));
}

function renderAdminPremium(users) {
    const box = $("adminPremium");
    box.replaceChildren();
    if (!users.length) { box.append(el("div", "growth-text", t("admin.none"))); return; }
    for (const u of users) {
        const until = Math.max(u.paidUntil || 0, u.bonusUntil || 0);
        const row = el("div", "admin-row");
        row.append(
            el("span", "admin-name", u.name || u.username || u.id),
            el("span", "admin-meta", `${u.plan ? u.plan.toUpperCase() : "BONUS"} · ${I18N.formatDate(until, lang)}`)
        );
        box.append(row);
    }
}

function renderAdminAds(ads) {
    const box = $("adminAds");
    box.replaceChildren();
    if (!ads.length) { box.append(el("div", "growth-text", t("admin.none"))); return; }
    for (const ad of ads) {
        const row = el("div", "admin-row");
        row.append(el("span", "admin-name", `${ad.kind === "video" ? "▶" : "▣"} ${ad.title || ad.mediaUrl}`));
        row.append(el("span", "admin-meta", `${ad.impressions} / ${ad.clicks}`));
        const toggle = el("button", "ghost-btn small", t(ad.active ? "admin.ad.off" : "admin.ad.on"));
        toggle.type = "button";
        toggle.addEventListener("click", async () => {
            renderAdminAds((await api("/api/admin/ads", { action: "toggle", id: ad.id })).ads);
        });
        const remove = el("button", "ghost-btn small danger", t("admin.ad.delete"));
        remove.type = "button";
        remove.addEventListener("click", async () => {
            renderAdminAds((await api("/api/admin/ads", { action: "delete", id: ad.id })).ads);
        });
        row.append(toggle, remove);
        box.append(row);
    }
}

$("adAdd").addEventListener("click", async () => {
    try {
        const result = await api("/api/admin/ads", {
            action: "create",
            kind: $("adKind").value,
            title: $("adTitle").value,
            mediaUrl: $("adMedia").value,
            linkUrl: $("adLink").value
        });
        renderAdminAds(result.ads);
        toast(t("admin.ad.saved"));
        for (const id of ["adTitle", "adMedia", "adLink"]) $(id).value = "";
    } catch (error) {
        toast(error.message);
    }
});

// ---------------------------------------------------------------------------
// Сеть, язык, запуск
// ---------------------------------------------------------------------------

function updateNetwork() {
    state.online = navigator.onLine;
    $("netBanner").hidden = state.online;
    if (!state.online) {
        // Без сети полезна только библиотека загрузок.
        if (state.view === "home" || state.view === "search") {
            showView("library");
            showSegment("downloads");
        }
    } else {
        homeLoadedAt = 0;
        loadMe();
        ensureFavoriteIds();
    }
    refreshOpenLists();
}

window.addEventListener("online", updateNetwork);
window.addEventListener("offline", updateNetwork);

$("langBtn").addEventListener("click", () => {
    const next = I18N.LANGS[(I18N.LANGS.indexOf(lang) + 1) % I18N.LANGS.length];
    changeLanguage(next);
});

document.addEventListener("click", event => {
    if (event.target.closest("button")) haptic("light");
});

$("homeMore").addEventListener("click", () => loadHome({ append: true }));

function registerServiceWorker() {
    if (!("serviceWorker" in navigator)) return;
    const secure = location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1";
    if (!secure) return;
    try {
        navigator.serviceWorker.register("sw.js").catch(() => {});
    } catch { /* не критично */ }
}

async function boot() {
    const savedFx = store.get("vkmx.fx");
    if (savedFx && typeof savedFx === "object") {
        for (const name of Object.keys(fx)) fx[name] = Boolean(savedFx[name]);
    }
    enforceEffectAccess();
    for (const button of $$(".fx-btn")) button.setAttribute("aria-pressed", String(Boolean(fx[button.dataset.fx])));

    audio.volume = Number($("volumeControl").value);
    applyLanguage();
    showNewYear();
    updatePremiumLocks();
    $("netBanner").hidden = state.online;
    $("searchStatus").textContent = t("search.hint");
    $("seekBar").style.setProperty("--p", "0%");

    registerServiceWorker();

    if (!state.online) {
        showView("library");
        showSegment("downloads");
        return;
    }

    await loadMe();
    enforceEffectAccess();
    ensureFavoriteIds();
    loadHome();
    loadAdBanner();
    openStartParam();
    afterLoadPrompts();
}

boot();

$("npArtist").addEventListener("click", () => {
    const track = state.current;
    if (track?.performer && !track.external) { closeNowPlaying?.(); openArtist(track.performer); }
});
$("npDislike").addEventListener("click", () => dislikeTrack(state.current));
