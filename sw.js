/*
VKMUSICX — SERVICE WORKER

Нужен только для того, чтобы Mini App открывался без сети (оболочка приложения хранится в кэше).
Сначала всегда пробуем сеть, поэтому после обновления сайта пользователи получают свежую версию;
кэш используется, только если сети нет. Музыка и API сюда не попадают (другой домен).
Загруженные треки лежат в отдельном кэше vkmx-offline-v1, его этот файл не трогает.
*/
const SHELL_CACHE = "vkmx-shell-v10";
const SHELL_FILES = ["./", "index.html", "style.css", "i18n.js", "offline.js", "app.js"];

self.addEventListener("install", event => {
    event.waitUntil(
        caches.open(SHELL_CACHE)
            .then(cache => cache.addAll(SHELL_FILES))
            .then(() => self.skipWaiting())
    );
});

self.addEventListener("activate", event => {
    event.waitUntil(
        caches.keys()
            .then(keys => Promise.all(
                keys
                    .filter(key => key.startsWith("vkmx-shell-") && key !== SHELL_CACHE)
                    .map(key => caches.delete(key))
            ))
            .then(() => self.clients.claim())
    );
});

self.addEventListener("fetch", event => {
    const request = event.request;
    const url = new URL(request.url);
    if (request.method !== "GET" || url.origin !== self.location.origin) return;

    event.respondWith(
        fetch(request)
            .then(response => {
                if (response.ok) {
                    const copy = response.clone();
                    caches.open(SHELL_CACHE).then(cache => cache.put(request, copy));
                }
                return response;
            })
            .catch(() => caches.match(request).then(hit => {
                if (hit) return hit;
                if (request.mode === "navigate") return caches.match("index.html");
                return Response.error();
            }))
    );
});
