-- Рост и монетизация: бонусные дни Premium, рефералы, реклама, статистика, пакеты 7/90 дней.
-- Только добавление новых таблиц (IF NOT EXISTS): заказы, платежи и подписки Stars не затрагиваются.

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
