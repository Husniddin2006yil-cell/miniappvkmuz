-- Кэш внешних обложек: только ссылка. url IS NULL означает «искали, не нашли».
CREATE TABLE IF NOT EXISTS track_cover_ext (
  track_id INTEGER PRIMARY KEY,
  url TEXT,
  checked_at INTEGER NOT NULL
);
