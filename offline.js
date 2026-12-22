/*
VKMUSICX — ОФЛАЙН-ЗАГРУЗКИ (тариф PREMIUM)

Треки сохраняются в Cache Storage браузера Mini App, а описания (название, исполнитель, размер) —
в localStorage. Воспроизведение офлайн идёт из blob-ссылки, поэтому сеть не нужна.
Доступ к загрузкам проверяет app.js: после окончания PREMIUM они блокируются, но не удаляются.
*/
(function (root) {
    "use strict";

    const CACHE_NAME = "vkmx-offline-v1";
    const META_KEY = "vkmx.offline";
    const objectUrls = new Map();

    class OfflineError extends Error {
        constructor(code) {
            super(code);
            this.code = code; // "unsupported" | "nospace" | "failed"
        }
    }

    const audioKey = id => `/__offline/audio/${id}`;
    const coverKey = id => `/__offline/cover/${id}`;

    function readMeta() {
        try {
            const parsed = JSON.parse(localStorage.getItem(META_KEY) || "{}");
            return parsed && typeof parsed === "object" ? parsed : {};
        } catch {
            return {};
        }
    }

    function writeMeta(meta) {
        try { localStorage.setItem(META_KEY, JSON.stringify(meta)); } catch { /* хранилище недоступно */ }
    }

    function supported() {
        return typeof caches !== "undefined" && typeof Blob !== "undefined";
    }

    async function download(url, onProgress) {
        const response = await fetch(url);
        if (!response.ok) throw new OfflineError("failed");
        const total = Number(response.headers.get("Content-Length")) || 0;
        const type = response.headers.get("Content-Type") || "audio/mpeg";

        if (!response.body || !response.body.getReader) {
            const blob = await response.blob();
            if (onProgress) onProgress(1);
            return { blob, type };
        }

        const reader = response.body.getReader();
        const chunks = [];
        let received = 0;
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            chunks.push(value);
            received += value.length;
            if (total && onProgress) onProgress(Math.min(1, received / total));
        }
        if (onProgress) onProgress(1);
        return { blob: new Blob(chunks, { type }), type };
    }

    async function save(track, { audioUrl, coverUrl, onProgress } = {}) {
        if (!supported()) throw new OfflineError("unsupported");
        const { blob, type } = await download(audioUrl, onProgress);
        const cache = await caches.open(CACHE_NAME);

        try {
            await cache.put(audioKey(track.id), new Response(blob, {
                headers: { "Content-Type": type, "Content-Length": String(blob.size) }
            }));
        } catch (error) {
            await cache.delete(audioKey(track.id)).catch(() => {});
            throw new OfflineError(error && error.name === "QuotaExceededError" ? "nospace" : "failed");
        }

        let hasCover = false;
        if (coverUrl) {
            try {
                const response = await fetch(coverUrl);
                if (response.ok) {
                    await cache.put(coverKey(track.id), new Response(await response.blob(), {
                        headers: { "Content-Type": response.headers.get("Content-Type") || "image/jpeg" }
                    }));
                    hasCover = true;
                }
            } catch { /* обложка необязательна */ }
        }

        const meta = readMeta();
        meta[track.id] = {
            id: track.id,
            title: track.title,
            performer: track.performer || "",
            duration: Number(track.duration) || 0,
            size: blob.size,
            savedAt: Date.now(),
            hasCover
        };
        writeMeta(meta);
        try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch { /* не критично */ }
        return meta[track.id];
    }

    function revoke(key) {
        const url = objectUrls.get(key);
        if (url) {
            URL.revokeObjectURL(url);
            objectUrls.delete(key);
        }
    }

    async function blobUrl(key, cacheKey) {
        if (!supported()) return null;
        if (objectUrls.has(key)) return objectUrls.get(key);
        const cache = await caches.open(CACHE_NAME);
        const hit = await cache.match(cacheKey);
        if (!hit) return null;
        const url = URL.createObjectURL(await hit.blob());
        objectUrls.set(key, url);
        return url;
    }

    async function remove(id) {
        const meta = readMeta();
        delete meta[id];
        writeMeta(meta);
        revoke(`a${id}`);
        revoke(`c${id}`);
        if (supported()) {
            const cache = await caches.open(CACHE_NAME);
            await cache.delete(audioKey(id));
            await cache.delete(coverKey(id));
        }
    }

    async function clear() {
        writeMeta({});
        for (const key of Array.from(objectUrls.keys())) revoke(key);
        if (supported()) await caches.delete(CACHE_NAME);
    }

    const list = () => Object.values(readMeta()).sort((a, b) => b.savedAt - a.savedAt);

    root.Offline = {
        OfflineError,
        supported,
        save,
        remove,
        clear,
        list,
        has: id => Object.prototype.hasOwnProperty.call(readMeta(), id),
        get: id => readMeta()[id] || null,
        totalSize: () => list().reduce((sum, item) => sum + (Number(item.size) || 0), 0),
        audioUrl: id => blobUrl(`a${id}`, audioKey(id)),
        coverUrl: id => blobUrl(`c${id}`, coverKey(id))
    };
})(typeof window !== "undefined" ? window : globalThis);
