CREATE TABLE IF NOT EXISTS orders (
  order_id TEXT PRIMARY KEY,
  tg_user_id TEXT NOT NULL,
  plan TEXT NOT NULL CHECK (plan IN ('pro', 'premium')),
  amount INTEGER NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL CHECK (currency = 'XTR'),
  status TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'failed')),
  invoice_url TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orders_user_created ON orders (tg_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_user_plan_status ON orders (tg_user_id, plan, status, created_at DESC);

CREATE TABLE IF NOT EXISTS payments (
  charge_id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  tg_user_id TEXT NOT NULL,
  plan TEXT NOT NULL CHECK (plan IN ('pro', 'premium')),
  amount INTEGER NOT NULL,
  currency TEXT NOT NULL CHECK (currency = 'XTR'),
  paid_at INTEGER NOT NULL,
  is_recurring INTEGER NOT NULL DEFAULT 0,
  is_first_recurring INTEGER NOT NULL DEFAULT 0,
  subscription_expires_at INTEGER NOT NULL,
  update_id INTEGER,
  FOREIGN KEY (order_id) REFERENCES orders(order_id)
);
CREATE INDEX IF NOT EXISTS idx_payments_user_paid ON payments (tg_user_id, paid_at DESC);

CREATE TABLE IF NOT EXISTS subscriptions (
  tg_user_id TEXT PRIMARY KEY,
  plan TEXT NOT NULL CHECK (plan IN ('pro', 'premium')),
  status TEXT NOT NULL CHECK (status IN ('active', 'expired')),
  expires_at INTEGER NOT NULL,
  auto_renew INTEGER NOT NULL DEFAULT 1 CHECK (auto_renew IN (0, 1)),
  subscription_charge_id TEXT NOT NULL,
  last_charge_id TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS webhook_updates (
  update_id INTEGER PRIMARY KEY,
  processed_at INTEGER NOT NULL
);

-- Музыкальная библиотека: каждый аудиопост канала индексируется ботом.
CREATE TABLE IF NOT EXISTS tracks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  file_unique_id TEXT NOT NULL UNIQUE,
  file_id TEXT NOT NULL,
  title TEXT NOT NULL,
  performer TEXT NOT NULL DEFAULT '',
  duration INTEGER NOT NULL DEFAULT 0,
  file_size INTEGER,
  mime_type TEXT,
  search_text TEXT NOT NULL,
  channel_id TEXT,
  message_id INTEGER,
  added_at INTEGER NOT NULL,
  hidden INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_tracks_added ON tracks (added_at DESC, id DESC);

-- Обложки треков (миниатюра аудио из Telegram). Отдельная таблица, чтобы схему можно было
-- безопасно применять повторно поверх уже существующей базы.
CREATE TABLE IF NOT EXISTS track_covers (
  track_id INTEGER PRIMARY KEY,
  thumb_file_id TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS track_cover_ext (
  track_id INTEGER PRIMARY KEY,
  url TEXT,
  checked_at INTEGER NOT NULL
);

-- Избранное пользователя.
CREATE TABLE IF NOT EXISTS favorites (
  tg_user_id TEXT NOT NULL,
  track_id INTEGER NOT NULL,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (tg_user_id, track_id)
);
CREATE INDEX IF NOT EXISTS idx_favorites_user_added ON favorites (tg_user_id, added_at DESC);

-- Плейлисты (тариф PREMIUM).
CREATE TABLE IF NOT EXISTS playlists (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tg_user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_playlists_user ON playlists (tg_user_id, id DESC);

CREATE TABLE IF NOT EXISTS playlist_tracks (
  playlist_id INTEGER NOT NULL,
  track_id INTEGER NOT NULL,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (playlist_id, track_id)
);

-- Язык интерфейса и бота (ru / en / uz).
CREATE TABLE IF NOT EXISTS user_settings (
  tg_user_id TEXT PRIMARY KEY,
  lang TEXT NOT NULL CHECK (lang IN ('ru', 'en', 'uz')),
  updated_at INTEGER NOT NULL
);

-- Учёт прослушиваний для дневного лимита бесплатного тарифа (day = дни от эпохи, UTC).
CREATE TABLE IF NOT EXISTS play_log (
  tg_user_id TEXT NOT NULL,
  day INTEGER NOT NULL,
  track_id INTEGER NOT NULL,
  PRIMARY KEY (tg_user_id, day, track_id)
);
CREATE INDEX IF NOT EXISTS idx_play_log_day ON play_log (day);

-- Запросы пользователей на треки, которых ещё нет в библиотеке.
CREATE TABLE IF NOT EXISTS music_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tg_user_id TEXT NOT NULL,
  query TEXT NOT NULL,
  norm_query TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
  track_id INTEGER,
  created_at INTEGER NOT NULL,
  fulfilled_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_requests_user_created ON music_requests (tg_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_requests_status ON music_requests (status, id DESC);

-- Аудио, присланное пользователями боту: ждёт решения администратора.
-- status: pending → approved (трек опубликован в канале и добавлен в каталог) или rejected.
CREATE TABLE IF NOT EXISTS audio_submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tg_user_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  file_id TEXT NOT NULL,
  file_unique_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  performer TEXT NOT NULL DEFAULT '',
  duration INTEGER NOT NULL DEFAULT 0,
  file_size INTEGER,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  track_id INTEGER,
  decided_by TEXT,
  created_at INTEGER NOT NULL,
  decided_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_submissions_user_created ON audio_submissions (tg_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_submissions_unique ON audio_submissions (file_unique_id, status);

-- ===== Рост и монетизация (то же, что migrations/0004_growth.sql) =====

-- Все, кто открывал бота или Mini App (для админ-панели и статистики).
CREATE TABLE IF NOT EXISTS app_users (
  tg_user_id TEXT PRIMARY KEY,
  first_name TEXT NOT NULL DEFAULT '',
  username TEXT NOT NULL DEFAULT '',
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_app_users_last_seen ON app_users (last_seen);

-- Каждое прослушивание (для личной статистики): трек, время начала, секунд прослушано.
CREATE TABLE IF NOT EXISTS listen_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tg_user_id TEXT NOT NULL,
  track_id INTEGER NOT NULL,
  played_at INTEGER NOT NULL,
  seconds INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_listen_user ON listen_events (tg_user_id, played_at);

-- Бонусный Premium (за рекламу, рефералов, пакеты 7/90 дней): до какого момента действует.
CREATE TABLE IF NOT EXISTS bonus_premium (
  tg_user_id TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);

-- Журнал выдачи бонусных дней. UNIQUE (source, ref) гарантирует «одна награда за одно событие».
CREATE TABLE IF NOT EXISTS premium_grants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tg_user_id TEXT NOT NULL,
  days INTEGER NOT NULL CHECK (days > 0),
  source TEXT NOT NULL CHECK (source IN ('ads', 'referral', 'pack')),
  ref TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (source, ref)
);
CREATE INDEX IF NOT EXISTS idx_grants_user ON premium_grants (tg_user_id, source);

-- Приглашения: кто кого пригласил. qualified_at — друг нажал Start и послушал 1 трек.
CREATE TABLE IF NOT EXISTS referrals (
  invitee_id TEXT PRIMARY KEY,
  inviter_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  qualified_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_referrals_inviter ON referrals (inviter_id);

-- Просмотры наградной рекламы. day — номер UTC-дня.
CREATE TABLE IF NOT EXISTS ad_views (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tg_user_id TEXT NOT NULL,
  day INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  callback_at INTEGER,
  imp_id TEXT,
  confirmed_at INTEGER,
  status TEXT NOT NULL DEFAULT 'started' CHECK (status IN ('started', 'confirmed'))
);
CREATE INDEX IF NOT EXISTS idx_ad_views_user_day ON ad_views (tg_user_id, day, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ad_views_imp ON ad_views (imp_id) WHERE imp_id IS NOT NULL;

-- Собственные рекламные объявления (баннер/видео), которыми управляет администратор.
CREATE TABLE IF NOT EXISTS ads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('image', 'video')),
  title TEXT NOT NULL DEFAULT '',
  media_url TEXT NOT NULL,
  link_url TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  impressions INTEGER NOT NULL DEFAULT 0,
  clicks INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

-- Разовые пакеты Premium (7 и 90 дней) за Stars. Отдельно от orders/payments (там plan только pro/premium).
CREATE TABLE IF NOT EXISTS pack_orders (
  order_id TEXT PRIMARY KEY,
  tg_user_id TEXT NOT NULL,
  days INTEGER NOT NULL CHECK (days IN (7, 90)),
  amount INTEGER NOT NULL CHECK (amount > 0),
  status TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'failed')),
  invoice_url TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pack_orders_user ON pack_orders (tg_user_id, days, status, created_at DESC);

CREATE TABLE IF NOT EXISTS pack_payments (
  charge_id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  tg_user_id TEXT NOT NULL,
  days INTEGER NOT NULL,
  amount INTEGER NOT NULL,
  paid_at INTEGER NOT NULL,
  update_id INTEGER
);
CREATE INDEX IF NOT EXISTS idx_pack_payments_paid ON pack_payments (paid_at);

-- ===== Жанры и настроения (то же, что migrations/0005_discover.sql) =====
CREATE TABLE IF NOT EXISTS track_tags (
  track_id INTEGER NOT NULL,
  tag TEXT NOT NULL,
  PRIMARY KEY (track_id, tag)
);
CREATE INDEX IF NOT EXISTS idx_track_tags_tag ON track_tags (tag);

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

CREATE TABLE IF NOT EXISTS gift_orders (
  order_id TEXT PRIMARY KEY,
  buyer_id TEXT NOT NULL,
  recipient_id TEXT,
  recipient_username TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL CHECK (kind IN ('premium', 'sticker')),
  item TEXT NOT NULL,
  amount INTEGER NOT NULL,
  message TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  delivered INTEGER NOT NULL DEFAULT 0,
  charge_id TEXT,
  invoice_url TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_gift_orders_buyer ON gift_orders (buyer_id, created_at);
CREATE INDEX IF NOT EXISTS idx_gift_orders_pending ON gift_orders (delivered, recipient_username);

CREATE TABLE IF NOT EXISTS user_gifts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id TEXT NOT NULL,
  code TEXT NOT NULL,
  from_id TEXT NOT NULL,
  message TEXT NOT NULL DEFAULT '',
  order_id TEXT UNIQUE,
  created_at INTEGER NOT NULL,
  seen_at INTEGER,
  transferred INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_user_gifts_owner ON user_gifts (owner_id, seen_at);

-- Мой год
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
