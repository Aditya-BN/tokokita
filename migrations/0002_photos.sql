ALTER TABLE products ADD COLUMN photo TEXT;                       -- key of the photo shown on the till
ALTER TABLE products ADD COLUMN sold INTEGER NOT NULL DEFAULT 0;  -- pieces sold, so best sellers come first
ALTER TABLE products ADD COLUMN ref TEXT;                         -- which goods-in entry created it
CREATE UNIQUE INDEX products_ref ON products(ref) WHERE ref IS NOT NULL;

-- One row per picture a product is recognised by. Rows learned at the till keep only the numbers, not a picture.
CREATE TABLE product_photos (
  key TEXT PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products(id),
  image BLOB, vec TEXT, created_at INTEGER NOT NULL
);
CREATE INDEX product_photos_product ON product_photos(product_id, created_at);
