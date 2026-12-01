// scripts/seed.js
// The ONLY code path that opens the database in writable mode.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { config } from '../src/config.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readSql = (file) => fs.readFileSync(path.join(root, 'db', file), 'utf8');

fs.mkdirSync(path.dirname(path.resolve(config.dbPath)), { recursive: true });

const db = new Database(config.dbPath);
db.pragma('foreign_keys = ON');

// Atomic: either the full schema + seed lands, or nothing does.
db.transaction(() => {
  db.exec(readSql('schema.sql'));
  db.exec(readSql('seed.sql'));
})();

const counts = db
  .prepare(
    `SELECT (SELECT COUNT(*) FROM products)  AS products,
            (SELECT COUNT(*) FROM locations) AS locations,
            (SELECT COUNT(*) FROM inventory) AS inventory`,
  )
  .get();

console.log(`Seeded ${config.dbPath}`, counts);
db.close();