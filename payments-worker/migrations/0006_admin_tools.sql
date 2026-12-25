-- v9: скрытие треков (по просьбе правообладателя). Только добавление колонки, данные не меняются.
ALTER TABLE tracks ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
