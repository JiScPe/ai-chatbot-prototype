// src/sqlValidator.js
import { config } from './config.js';

export class SqlValidationError extends Error {
  constructor(message, { code = 'SQL_REJECTED', retriable = false } = {}) {
    super(message);
    this.name = 'SqlValidationError';
    this.code = code;
    this.retriable = retriable; // true => LLM may repair; false => security block
  }
}

const ALLOWED_TABLES = new Set(['products', 'locations', 'inventory']);

// REPLACE is deliberately absent: it's also a harmless scalar function, and
// statement-level REPLACE is impossible because queries must start with SELECT/WITH.
const FORBIDDEN_KEYWORDS =
  /\b(INSERT|UPDATE|DELETE|UPSERT|MERGE|DROP|CREATE|ALTER|TRUNCATE|ATTACH|DETACH|PRAGMA|VACUUM|REINDEX|ANALYZE|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|RETURNING|INTO|RECURSIVE)\b/i;

const FORBIDDEN_FUNCTIONS = /\b(load_extension|readfile|writefile|edit|fts3_tokenizer)\s*\(/i;

// Internal catalog tables and table-valued pragma functions (pragma_table_info, ...).
const SYSTEM_OBJECTS = /\b(sqlite_\w*|pragma_\w+)\b/i;

function fail(message, code, retriable = false) {
  throw new SqlValidationError(message, { code, retriable });
}

/**
 * Validates LLM-generated SQL. Returns the normalized SQL or throws SqlValidationError.
 * Lexical checks run on a copy with string literals masked, so data values
 * like 'Drop Cloth' never trigger false positives.
 */
export function validateSql(rawSql) {
  if (typeof rawSql !== 'string' || rawSql.trim() === '') {
    fail('Generated SQL is empty.', 'SQL_EMPTY', true);
  }

  // Normalize: strip markdown fences some local models emit, plus one trailing semicolon.
  const sql = rawSql
    .trim()
    .replace(/^```(?:sql)?\s*/i, '')
    .replace(/\s*```$/, '')
    .replace(/;\s*$/, '')
    .trim();

  if (sql.length > config.limits.maxSqlChars) fail('Generated SQL is too long.', 'SQL_TOO_LONG', true);

  // 1. Mask string literals ('' is SQLite's escaped quote).
  const masked = sql.replace(/'(?:[^']|'')*'/g, ' __lit__ ');
  if (masked.includes("'")) fail('Unterminated string literal.', 'SQL_SYNTAX', true);

  // 2. Structural checks.
  if (masked.includes(';')) fail('Multiple statements are not allowed.', 'SQL_MULTI_STATEMENT');
  if (/--|\/\*/.test(masked)) fail('SQL comments are not allowed.', 'SQL_COMMENT');

  // 3. Unwrap quoted identifiers so "sqlite_master" or [DROP] cannot evade the deny-lists.
  const scan = masked.replace(/"([^"]*)"|`([^`]*)`|\[([^\]]*)\]/g, (_m, a, b, c) => ` ${a ?? b ?? c} `);

  // 4. Statement type: plain SELECT or CTE only.
  if (!/^\s*(SELECT|WITH)\b/i.test(scan)) fail('Only SELECT queries are permitted.', 'SQL_NOT_SELECT');

  // 5. Deny-lists.
  const keyword = scan.match(FORBIDDEN_KEYWORDS);
  if (keyword) fail(`Forbidden keyword: ${keyword[1].toUpperCase()}`, 'SQL_FORBIDDEN_KEYWORD');

  const fn = scan.match(FORBIDDEN_FUNCTIONS);
  if (fn) fail(`Forbidden function: ${fn[1]}`, 'SQL_FORBIDDEN_FUNCTION');

  const sys = scan.match(SYSTEM_OBJECTS);
  if (sys) fail(`Access to system object "${sys[1]}" is not allowed.`, 'SQL_SYSTEM_OBJECT');

  // 6. Table allow-list (CTE names declared in this query are also allowed).
  const cteNames = new Set(
    [...scan.matchAll(/(?:\bWITH|,)\s*([A-Za-z_]\w*)\s*(?:\([^)]*\))?\s*AS\s*\(/gi)].map((m) =>
      m[1].toLowerCase(),
    ),
  );
  for (const [, table] of scan.matchAll(/\b(?:FROM|JOIN)\s+([A-Za-z_]\w*)/gi)) {
    const name = table.toLowerCase();
    if (!ALLOWED_TABLES.has(name) && !cteNames.has(name)) {
      fail(
        `Unknown table "${table}". Allowed tables: ${[...ALLOWED_TABLES].join(', ')}.`,
        'SQL_UNKNOWN_TABLE',
        true,
      );
    }
  }

  return sql;
}