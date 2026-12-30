-- Статистика и «Семья»: только добавляем таблицы, существующие данные не трогаем.
CREATE TABLE IF NOT EXISTS user_activity (
  day INTEGER NOT NULL,
  tg_user_id TEXT NOT NULL,
  PRIMARY KEY (day, tg_user_id)
);
CREATE INDEX IF NOT EXISTS idx_user_activity_user ON user_activity (tg_user_id, day);

CREATE TABLE IF NOT EXISTS event_counts (
  day INTEGER NOT NULL,
  name TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, name)
);

CREATE TABLE IF NOT EXISTS missed_queries (
  day INTEGER NOT NULL,
  query TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, query)
);
