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
const I18N = window.I18N;
const t = (key, vars) => I18N.t(key, vars);

if (tg) {
    try {
        tg.ready();
        tg.expand();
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

const FREE_LIMITS = { dailyPlays: 20, dailyRequests: 3, favorites: 20 };

function plan() {
    if (!state.me) return "free";
    if (state.me.expiresAt && state.me.expiresAt * 1000 < Date.now()) return "free";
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
        cancel.hidden = !me.autoRenew;
    } else {
        status.textContent = t("status.free");
        const used = me?.usage?.playsToday ?? 0;
        const limit = limits().dailyPlays ?? FREE_LIMITS.dailyPlays;
        usage.textContent = t("usage.plays", { used, limit });
        cancel.hidden = true;
    }
}

// ---------------------------------------------------------------------------
// Навигация
// ---------------------------------------------------------------------------

function showView(name) {
    state.view = name;
    for (const view of $$(".view")) view.classList.toggle("active", view.dataset.view === name);
    for (const button of $$(".nav-btn")) button.classList.toggle("active", button.dataset.go === name);
    window.scrollTo({ top: 0 });
    if (name === "library") refreshLibrary();
    if (name === "premium") loadMe();
    if (name === "home") loadHome();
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

function fillCover(container, track, extraClass) {
    container.replaceChildren();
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
            el("span", "track-artist", track.performer || t("np.unknown_artist"))
        );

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
        const current = state.current && Number(row.dataset.id) === state.current.id;
        row.classList.toggle("current", Boolean(current));
        row.classList.toggle("is-playing", Boolean(current) && !audio.paused);
    }
}

// ---------------------------------------------------------------------------
// Главная
// ---------------------------------------------------------------------------

let homeLoadedAt = 0;

async function loadHome() {
    renderRecent();
    renderResume();
    const status = $("homeStatus");
    if (!tg?.initData) {
        status.textContent = t("search.tg");
        return;
    }
    if (!state.online) {
        status.textContent = t("net.offline");
        return;
    }
    if (state.homeTracks.length && Date.now() - homeLoadedAt < 30_000) return;
    status.textContent = t("search.loading");
    try {
        const data = await api("/api/search", { query: "" });
        state.homeTracks = data.tracks || [];
        homeLoadedAt = Date.now();
        status.textContent = state.homeTracks.length ? "" : t("home.empty");
        renderTracks($("homeList"), state.homeTracks, { context: "home" });
    } catch (error) {
        status.textContent = error.message;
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
    } catch (error) {
        if (seq !== searchSeq) return;
        list.replaceChildren();
        status.textContent = error.message || t("search.failed");
    }
}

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
    setTimeout(() => { if (!sheet.classList.contains("open")) sheet.hidden = true; }, 240);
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
    const body = el("div");
    body.appendChild(el("div", "sheet-text", text || t("up.text.premium")));
    const actions = el("div", "sheet-actions");
    const go = el("button", "primary-btn", t("up.btn"));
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
    const rows = [];
    const fav = state.favIds.has(track.id);

    rows.push(actionRow("heart", t(fav ? "act.fav.remove" : "act.fav.add"), () => toggleFavorite(track)));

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
    state.queue = tracks.slice();
    state.queueIndex = index;
    state.isLocalFile = false;
    loadTrack(state.queue[index], { startAt });
}

async function resolveSource(track) {
    // Скачанное и разблокированное играет без сети.
    if (isDownloaded(track) && downloadsUnlocked()) {
        const url = await Offline.audioUrl(track.id);
        if (url) return { url, offline: true };
    }
    if (!tg?.initData) throw new ApiError(t("search.tg"), 401, "no_telegram");
    if (!state.online) throw new ApiError(t("net.offline"), 0, "network");
    const data = await api("/api/play", { trackId: track.id });
    if (state.me?.usage && data.remaining !== null && data.remaining !== undefined) {
        state.me.usage.playsToday = Math.max(0, (limits().dailyPlays ?? FREE_LIMITS.dailyPlays) - data.remaining);
        renderProfile();
    }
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
        if (error.code === "play_limit") openUpsellSheet("up.title.limit", error.message);
        else toast(error.message || t("np.error"));
        updatePlayState();
        return;
    }
    if (token !== state.playToken) return;

    ensureAudioChain();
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
});

function updatePlayState() {
    const playing = !audio.paused && !audio.ended && Boolean(audio.getAttribute("src"));
    setIcon($("btnPlay"), playing ? "pause" : "play");
    setIcon($("miniToggle"), playing ? "pause" : "play");
    $("btnPlay").setAttribute("aria-label", t(playing ? "aria.pause" : "aria.play"));
    $("miniToggle").setAttribute("aria-label", t(playing ? "aria.pause" : "aria.play"));
    $("visualizer").classList.toggle("playing", playing);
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
    let index = state.queueIndex + 1;
    if (state.shuffle) index = randomIndex(state.queue.length, state.queueIndex);
    if (index >= state.queue.length) {
        if (state.repeat === "all" || !auto) index = 0;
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

function renderCurrentTrackInfo() {
    const track = state.current;
    if (!track) return;
    const artist = track.performer || t("np.unknown_artist");
    $("miniName").textContent = track.title;
    $("miniArtist").textContent = artist;
    $("npTitle").textContent = track.title;
    $("npArtist").textContent = artist;
    fillCover($("miniCover"), track);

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
    ensureAudioChain();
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
    const track = state.current;
    const artwork = track.coverUrl && state.online
        ? [{ src: track.coverUrl, sizes: "512x512" }]
        : [];
    try {
        navigator.mediaSession.metadata = new MediaMetadata({
            title: track.title,
            artist: track.performer || "",
            album: "VKMUSICX",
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

if ("mediaSession" in navigator) {
    const handlers = {
        play: () => audio.play().catch(() => {}),
        pause: () => audio.pause(),
        previoustrack: prevTrack,
        nexttrack: () => nextTrack(false),
        seekto: details => {
            if (details.seekTime !== undefined) audio.currentTime = details.seekTime;
        },
        seekbackward: () => { audio.currentTime = Math.max(0, audio.currentTime - 10); },
        seekforward: () => { audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + 10); }
    };
    for (const [action, handler] of Object.entries(handlers)) {
        try { navigator.mediaSession.setActionHandler(action, handler); } catch { /* не поддерживается */ }
    }
}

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
}

boot();
