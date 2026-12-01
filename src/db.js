// src/db.js
import Database from 'better-sqlite3';
import { config } from './config.js';

export class QueryExecutionError extends Error {
  constructor(message, { code = 'SQL_EXECUTION_ERROR', retriable = true } = {}) {
    super(message);
    this.name = 'QueryExecutionError';
    this.code = code;
    this.retriable = retriable;
  }
}

// Layer: read-only file handle. Any write attempt fails with SQLITE_READONLY.
export const db = new Database(config.dbPath, { readonly: true, fileMustExist: true });
// Layer: engine-level write guard for this connection.
db.pragma('query_only = ON');
// Don't execute SQL functions embedded in schema objects (views/triggers).
db.pragma('trusted_schema = OFF');

/**
 * Compile and execute a pre-validated SELECT. Compilation runs against the
 * real schema, so hallucinated tables/columns surface here as retriable errors.
 */
export function runReadOnlyQuery(sql, { maxRows = config.limits.maxRows } = {}) {
  let stmt;
  try {
    stmt = db.prepare(sql); // also rejects multi-statement strings
  } catch (err) {
    throw new QueryExecutionError(err.message, { code: 'SQL_COMPILE_ERROR', retriable: true });
  }

  // Engine-reported guarantees, independent of the regex validator.
  if (!stmt.reader || !stmt.readonly) {
    throw new QueryExecutionError('Statement is not a read-only query.', {
      code: 'SQL_NOT_READONLY',
      retriable: false,
    });
  }

  const columns = stmt.columns().map((c) => c.name);
  const rows = [];
  let truncated = false;

  try {
    // Stream rows and stop early: never load an unbounded result set.
    for (const row of stmt.iterate()) {
      if (rows.length === maxRows) {
        truncated = true;
        break;
      }
      rows.push(row);
    }
  } catch (err) {
    throw new QueryExecutionError(err.message, { code: 'SQL_RUNTIME_ERROR', retriable: true });
  }

  return { columns, rows, rowCount: rows.length, truncated };
}

/** Live domain values injected into the Text-to-SQL prompt at boot (trusted, fixed SQL). */
export function getDomainValues() {
  return {
    zones: db.prepare('SELECT DISTINCT warehouse_zone FROM locations ORDER BY 1').pluck().all(),
    categories: db.prepare('SELECT DISTINCT category FROM products ORDER BY 1').pluck().all(),
  };
}

// Fixed, parameterized probe used only for empty-result diagnostics.
const nearMatchStmt = db.prepare(`
  SELECT 'product' AS kind, p.sku AS value, p.name AS label
  FROM products p
  WHERE p.sku LIKE @term OR p.name LIKE @term OR p.category LIKE @term
  UNION ALL
  SELECT 'location' AS kind, l.location_code AS value, 'Zone ' || l.warehouse_zone AS label
  FROM locations l
  WHERE l.location_code LIKE @term
  LIMIT 5
`);

/**
 * Heuristic "did you mean" lookup: pulls string literals out of the generated
 * SQL and probes for similar SKUs, names, categories and bins.
 */
export function findNearMatches(sql) {
  const literals = [...sql.matchAll(/'((?:[^']|'')*)'/g)]
    .map((m) => m[1].replace(/''/g, "'").replace(/[%_]/g, '').trim())
    .filter((s) => s.length >= 2)
    .slice(0, 3);

  const found = new Map();
  for (const literal of literals) {
    // Pass 1: full literal. Pass 2: leading half (catches typos such as SKU-10O2).
    for (const term of [literal, literal.slice(0, Math.ceil(literal.length / 2))]) {
      const matches = nearMatchStmt.all({ term: `%${term}%` });
      if (matches.length > 0) {
        for (const m of matches) found.set(`${m.kind}:${m.value}`, m);
        break;
      }
    }
  }
  return [...found.values()].slice(0, 5);
}