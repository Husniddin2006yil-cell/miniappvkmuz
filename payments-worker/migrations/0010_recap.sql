-- «Мой год»: кеш распределения прослушиваний и картинка итогов для сторис. Только новые таблицы.
CREATE TABLE IF NOT EXISTS recap_cache (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS recap_images (
  tg_user_id TEXT PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,
  png_base64 TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
