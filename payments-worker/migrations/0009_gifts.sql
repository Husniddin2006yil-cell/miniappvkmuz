-- Подарки: Premium другу и виртуальные стикеры. Только новые таблицы.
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
