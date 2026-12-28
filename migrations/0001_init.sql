CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL) WITHOUT ROWID;

-- A batch that must not go through inserts 0 here. The CHECK fails and D1 rolls the whole batch back.
CREATE TABLE tx_guard (ok INTEGER CHECK (ok = 1));

CREATE TABLE users (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('owner','cashier')),
  active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL
);
CREATE TABLE credentials (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), public_key TEXT NOT NULL,
  counter INTEGER NOT NULL DEFAULT 0, transports TEXT NOT NULL DEFAULT '[]', label TEXT NOT NULL,
  synced INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, last_used_at INTEGER
);
CREATE INDEX credentials_user ON credentials(user_id);
CREATE TABLE sessions (
  id_hash TEXT PRIMARY KEY, key_hash TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id),
  cred_id TEXT NOT NULL, created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL,
  auth_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);
CREATE TABLE invites (
  token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), created_by TEXT NOT NULL,
  expires_at INTEGER NOT NULL, used_at INTEGER
);
CREATE TABLE recovery_codes (code_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), used_at INTEGER);
CREATE TABLE used_challenges (hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);

CREATE TABLE products (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, barcode TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '', price INTEGER NOT NULL CHECK (price >= 0),
  cost INTEGER NOT NULL DEFAULT 0 CHECK (cost >= 0), stock INTEGER NOT NULL DEFAULT 0,
  min_stock INTEGER NOT NULL DEFAULT 0, track_stock INTEGER NOT NULL DEFAULT 1,
  archived INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX products_barcode ON products(barcode) WHERE barcode <> '' AND archived = 0;

CREATE TABLE shifts (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, user_name TEXT NOT NULL, opened_at INTEGER NOT NULL,
  opening_cash INTEGER NOT NULL, closed_at INTEGER, counted_cash INTEGER, expected_cash INTEGER, note TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX shifts_open ON shifts(user_id) WHERE closed_at IS NULL;
CREATE TABLE cash_moves (
  id TEXT PRIMARY KEY, shift_id TEXT NOT NULL REFERENCES shifts(id), amount INTEGER NOT NULL,
  note TEXT NOT NULL, user_id TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX cash_moves_shift ON cash_moves(shift_id);

CREATE TABLE sales (
  id TEXT PRIMARY KEY, number TEXT NOT NULL UNIQUE, user_id TEXT NOT NULL, user_name TEXT NOT NULL,
  shift_id TEXT, created_at INTEGER NOT NULL, recorded_at INTEGER NOT NULL, qty INTEGER NOT NULL,
  subtotal INTEGER NOT NULL, discount INTEGER NOT NULL, tax INTEGER NOT NULL, tax_rate INTEGER NOT NULL,
  tax_inclusive INTEGER NOT NULL, total INTEGER NOT NULL, payment TEXT NOT NULL CHECK (payment IN ('cash','qris','transfer')),
  tendered INTEGER NOT NULL, change_due INTEGER NOT NULL, note TEXT NOT NULL DEFAULT '',
  offline INTEGER NOT NULL DEFAULT 0, flags TEXT NOT NULL DEFAULT '',
  voided_at INTEGER, voided_by TEXT, void_reason TEXT
);
CREATE INDEX sales_created ON sales(created_at);
CREATE INDEX sales_user ON sales(user_id, created_at);
CREATE INDEX sales_shift ON sales(shift_id) WHERE shift_id IS NOT NULL;
CREATE TABLE sale_items (
  sale_id TEXT NOT NULL REFERENCES sales(id), line INTEGER NOT NULL, product_id INTEGER NOT NULL,
  name TEXT NOT NULL, barcode TEXT NOT NULL, price INTEGER NOT NULL, cost INTEGER NOT NULL,
  qty INTEGER NOT NULL CHECK (qty > 0), total INTEGER NOT NULL, PRIMARY KEY (sale_id, line)
) WITHOUT ROWID;

CREATE TABLE stock_moves (
  id INTEGER PRIMARY KEY AUTOINCREMENT, product_id INTEGER NOT NULL REFERENCES products(id),
  type TEXT NOT NULL, qty INTEGER NOT NULL, balance INTEGER NOT NULL, note TEXT NOT NULL DEFAULT '',
  ref TEXT NOT NULL DEFAULT '', user_name TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX stock_moves_product ON stock_moves(product_id, id);
CREATE INDEX stock_moves_ref ON stock_moves(ref) WHERE ref <> '';

CREATE TABLE audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, user_name TEXT NOT NULL,
  action TEXT NOT NULL, detail TEXT NOT NULL DEFAULT ''
);

-- Google Sheets queue. Every entry already owns a fixed row, so sending it twice cannot duplicate it.
CREATE TABLE outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT, tab TEXT NOT NULL, kind TEXT NOT NULL DEFAULT '',
  ref TEXT NOT NULL, line INTEGER NOT NULL DEFAULT 0, row INTEGER NOT NULL
);
CREATE TABLE sheet_products (product_id INTEGER PRIMARY KEY, seq TEXT NOT NULL);
