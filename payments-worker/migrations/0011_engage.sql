-- Вовлечение: вкусы пользователя (онбординг), согласие на уведомления бота, журнал отправленных уведомлений.
-- Только новые таблицы (IF NOT EXISTS).
CREATE TABLE IF NOT EXISTS user_prefs (
  tg_user_id TEXT PRIMARY KEY,
  tags TEXT NOT NULL DEFAULT '',
  onboarded INTEGER NOT NULL DEFAULT 0,
  notify INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS notify_log (
  tg_user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  ref TEXT NOT NULL,
  sent_at INTEGER NOT NULL,
  PRIMARY KEY (tg_user_id, kind, ref)
);
CREATE INDEX IF NOT EXISTS idx_notify_log_sent ON notify_log (kind, sent_at);
