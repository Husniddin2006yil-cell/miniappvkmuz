-- Жанры и настроения треков (для подборок). Только новая таблица, существующие данные не затрагиваются.
CREATE TABLE IF NOT EXISTS track_tags (
  track_id INTEGER NOT NULL,
  tag TEXT NOT NULL,
  PRIMARY KEY (track_id, tag)
);
CREATE INDEX IF NOT EXISTS idx_track_tags_tag ON track_tags (tag);
