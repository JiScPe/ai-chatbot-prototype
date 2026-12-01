-- WMS mock schema (SQLite >= 3.31 for generated columns; bundled with better-sqlite3)
PRAGMA foreign_keys = ON;

DROP TABLE IF EXISTS inventory;
DROP TABLE IF EXISTS locations;
DROP TABLE IF EXISTS products;

CREATE TABLE products (
  id               INTEGER PRIMARY KEY,
  sku              TEXT    NOT NULL UNIQUE
                           CHECK (sku GLOB 'SKU-[0-9][0-9][0-9][0-9]'),
  name             TEXT    NOT NULL,
  category         TEXT    NOT NULL,
  unit_of_measure  TEXT    NOT NULL DEFAULT 'EA'
                           CHECK (unit_of_measure IN ('EA', 'ROLL', 'PAIR')),
  reorder_level    INTEGER NOT NULL DEFAULT 0 CHECK (reorder_level >= 0)
);

CREATE TABLE locations (
  id              INTEGER PRIMARY KEY,
  warehouse_zone  TEXT NOT NULL CHECK (warehouse_zone IN ('A', 'B', 'C')),
  aisle           TEXT NOT NULL,
  shelf           TEXT NOT NULL,
  -- Human-readable bin address, e.g. 'B-01-S2'
  location_code   TEXT GENERATED ALWAYS AS (warehouse_zone || '-' || aisle || '-' || shelf) VIRTUAL,
  UNIQUE (warehouse_zone, aisle, shelf)
);

CREATE TABLE inventory (
  id            INTEGER PRIMARY KEY,
  product_id    INTEGER NOT NULL REFERENCES products(id)  ON DELETE RESTRICT,
  location_id   INTEGER NOT NULL REFERENCES locations(id) ON DELETE RESTRICT,
  quantity      INTEGER NOT NULL CHECK (quantity >= 0),
  last_updated  TEXT    NOT NULL DEFAULT (datetime('now')),   -- ISO-8601 UTC
  UNIQUE (product_id, location_id)
);

CREATE INDEX idx_inventory_product  ON inventory(product_id);
CREATE INDEX idx_inventory_location ON inventory(location_id);
CREATE INDEX idx_locations_zone     ON locations(warehouse_zone);
CREATE INDEX idx_products_category  ON products(category);