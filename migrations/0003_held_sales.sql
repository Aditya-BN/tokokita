-- Prices a product had before, so an offline sale at a price that was really in use can be told from an invented one.
CREATE TABLE product_prices (product_id INTEGER NOT NULL, price INTEGER NOT NULL, until INTEGER NOT NULL);
CREATE INDEX product_prices_product ON product_prices(product_id, until);

-- Offline sales the server doesn't believe. They count nowhere until the owner approves them, and stay on record either way.
CREATE TABLE held_sales (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, user_name TEXT NOT NULL, shift_id TEXT,
  created_at INTEGER NOT NULL, received_at INTEGER NOT NULL, total INTEGER NOT NULL, flags TEXT NOT NULL,
  data TEXT NOT NULL,
  decided_at INTEGER, decided_by TEXT, decision TEXT CHECK (decision IN ('approved','rejected'))
);
CREATE INDEX held_sales_open ON held_sales(created_at) WHERE decided_at IS NULL;
