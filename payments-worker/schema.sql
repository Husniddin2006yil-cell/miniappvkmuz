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

CREATE TABLE IF NOT EXISTS users (
  telegram_id TEXT PRIMARY KEY,
  username TEXT,
  first_name TEXT,
  joined_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS tracks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  artist TEXT NOT NULL DEFAULT '',
  album TEXT NOT NULL DEFAULT '',
  duration INTEGER,
  file_id TEXT NOT NULL,
  file_unique_id TEXT NOT NULL,
  channel_message_id INTEGER,
  file_size INTEGER,
  mime_type TEXT NOT NULL DEFAULT 'audio/mpeg',
  media_kind TEXT NOT NULL DEFAULT 'audio' CHECK (media_kind IN ('audio','document')),
  search_norm TEXT NOT NULL DEFAULT '',
  uploader_id TEXT NOT NULL,
  rights_confirmed INTEGER NOT NULL DEFAULT 0 CHECK (rights_confirmed IN (0,1)),
  status TEXT NOT NULL CHECK (status IN ('awaiting_rights','pending','approved','rejected','removed')),
  created_at INTEGER NOT NULL,
  approved_at INTEGER,
  play_count INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (uploader_id) REFERENCES users(telegram_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_tracks_unique_file ON tracks(file_unique_id);
CREATE INDEX IF NOT EXISTS idx_tracks_status_created ON tracks(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tracks_status_plays ON tracks(status, play_count DESC);
CREATE INDEX IF NOT EXISTS idx_tracks_uploader ON tracks(uploader_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tracks_title ON tracks(title COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_tracks_artist ON tracks(artist COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_tracks_search_norm ON tracks(search_norm);

CREATE TABLE IF NOT EXISTS playlists (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(telegram_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_playlists_user_created ON playlists(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS playlist_tracks (
  playlist_id TEXT NOT NULL,
  track_id TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (playlist_id, track_id),
  FOREIGN KEY (playlist_id) REFERENCES playlists(id) ON DELETE CASCADE,
  FOREIGN KEY (track_id) REFERENCES tracks(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_playlist_tracks_order ON playlist_tracks(playlist_id, position, created_at);

CREATE TABLE IF NOT EXISTS favorites (
  user_id TEXT NOT NULL,
  track_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, track_id),
  FOREIGN KEY (user_id) REFERENCES users(telegram_id) ON DELETE CASCADE,
  FOREIGN KEY (track_id) REFERENCES tracks(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_favorites_user_created ON favorites(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS search_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  query TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open','fulfilled','closed')) DEFAULT 'open',
  created_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(telegram_id)
);
CREATE INDEX IF NOT EXISTS idx_search_requests_status_created ON search_requests(status, created_at DESC);

CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  track_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open','reviewed','removed','dismissed')) DEFAULT 'open',
  created_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(telegram_id),
  FOREIGN KEY (track_id) REFERENCES tracks(id)
);
CREATE INDEX IF NOT EXISTS idx_reports_status_created ON reports(status, created_at DESC);

CREATE TABLE IF NOT EXISTS play_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  track_id TEXT NOT NULL,
  played_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(telegram_id),
  FOREIGN KEY (track_id) REFERENCES tracks(id)
);
CREATE INDEX IF NOT EXISTS idx_play_events_track_time ON play_events(track_id, played_at DESC);
CREATE INDEX IF NOT EXISTS idx_play_events_user_time ON play_events(user_id, played_at DESC);

CREATE TABLE IF NOT EXISTS api_rate_limits (
  rate_key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL
);
