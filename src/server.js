// src/server.js
import express from 'express';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { db, runReadOnlyQuery, findNearMatches, getDomainValues, QueryExecutionError } from './db.js';
import { validateSql, SqlValidationError } from './sqlValidator.js';
import { generateSql, synthesizeAnswer, LlmError } from './llm.js';
import { buildSqlSystemPrompt } from './prompts.js';

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Structured JSON-lines audit log (ship to your log pipeline). */
const audit = (event, data) => console.log(JSON.stringify({ ts: new Date().toISOString(), event, ...data }));

// Built once at boot: schema docs + live domain values.
const SQL_SYSTEM_PROMPT = buildSqlSystemPrompt(getDomainValues());

const stripControlChars = (s) => s.replace(/[\u0000-\u001F\u007F]+/g, ' ').trim();

/** Step 1: extract and validate the natural-language question. */
function parseChatRequest(body) {
  const { maxQuestionChars, maxHistoryTurns } = config.limits;

  const question = typeof body?.question === 'string' ? stripControlChars(body.question) : '';
  if (question.length < 2) {
    throw new HttpError(400, 'INVALID_QUESTION', '"question" must be a non-empty string.');
  }
  if (question.length > maxQuestionChars) {
    throw new HttpError(400, 'QUESTION_TOO_LONG', `"question" must be at most ${maxQuestionChars} characters.`);
  }

  const history = (Array.isArray(body.history) ? body.history : [])
    .filter((t) => t && (t.role === 'user' || t.role === 'assistant') && typeof t.content === 'string')
    .slice(-maxHistoryTurns)
    .map((t) => ({ role: t.role, content: stripControlChars(t.content).slice(0, 1000) }));

  return { question, history };
}

/** Deterministic answer used when the synthesis LLM is unavailable. */
function fallbackAnswer({ rowCount, truncated }) {
  if (rowCount === 0) return 'No matching records were found for that question.';
  return `I found ${rowCount}${truncated ? '+' : ''} matching record(s). See the table below for details.`;
}

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '16kb' }));
app.use(express.static(path.join(path.dirname(fileURLToPath(import.meta.url)), '../public')));

app.post('/api/chat', async (req, res, next) => {
  const requestId = randomUUID();
  const startedAt = performance.now();
  let sql = null;
  let repairAttempts = 0;

  const meta = () => ({
    model: config.llm.model,
    repairAttempts,
    latencyMs: Math.round(performance.now() - startedAt),
  });

  try {
    // 1. Extract the user's question
    const { question, history } = parseChatRequest(req.body);

    // 2–4. Generate SQL -> validate -> execute, with a bounded self-repair loop
    let result = null;
    let repair = null;

    while (result === null) {
      const generated = await generateSql({ systemPrompt: SQL_SYSTEM_PROMPT, question, history, repair });

      // Ambiguous or out-of-scope: answer directly, never touch the DB
      if (generated.type !== 'sql') {
        audit('non_sql_response', { requestId, type: generated.type });
        return res.json({
          requestId,
          type: generated.type,
          answer: generated.message,
          options: generated.options ?? [],
          sql: null,
          data: null,
          meta: meta(),
        });
      }

      sql = generated.sql;
      try {
        sql = validateSql(sql); // 3. deterministic guard
        result = runReadOnlyQuery(sql); // 4. read-only execution
      } catch (err) {
        const retriable =
          (err instanceof SqlValidationError || err instanceof QueryExecutionError) && err.retriable;
        if (!retriable || repairAttempts >= config.limits.maxRepairAttempts) throw err;

        repairAttempts += 1;
        repair = { sql, error: err.message };
        audit('sql_repair', { requestId, attempt: repairAttempts, sql, error: err.message });
      }
    }

    audit('sql_executed', { requestId, sql, rowCount: result.rowCount, truncated: result.truncated });

    // Empty-result diagnostics (fixed, parameterized probes)
    const hints = result.rowCount === 0 ? findNearMatches(sql) : [];

    // 5. Secondary LLM call: rows -> conversational answer (with deterministic fallback)
    let answer;
    try {
      answer = await synthesizeAnswer({ question, sql, result, hints });
    } catch (err) {
      audit('synthesis_failed', { requestId, error: err.message });
      answer = fallbackAnswer(result);
    }

    return res.json({
      requestId,
      type: 'answer',
      answer,
      options: [],
      sql,
      data: { ...result, hints },
      meta: meta(),
    });
  } catch (err) {
    err.requestId = requestId;
    err.sql ??= sql;
    return next(err);
  }
});

app.use('/api', (req, res) => {
  res.status(404).json({ type: 'error', error: { code: 'NOT_FOUND', message: 'Unknown API route.' } });
});

// Central error mapping -> stable client envelope; internals never leak.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, _next) => {
  const requestId = err.requestId ?? randomUUID();
  const send = (status, type, code, message) => res.status(status).json({ requestId, type, error: { code, message } });

  if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') {
    return send(err.status ?? 400, 'error', 'INVALID_JSON', 'Request body must be valid JSON under 16 KB.');
  }
  if (err instanceof HttpError) {
    return send(err.status, 'error', err.code, err.message);
  }
  if ((err instanceof SqlValidationError || err instanceof QueryExecutionError) && !err.retriable) {
    audit('sql_blocked', { requestId, code: err.code, reason: err.message, sql: err.sql });
    return send(422, 'blocked', err.code, 'Only read-only inventory lookups are allowed. Please rephrase your question.');
  }
  if (err instanceof SqlValidationError || err instanceof QueryExecutionError) {
    audit('sql_unresolvable', { requestId, code: err.code, reason: err.message, sql: err.sql });
    return send(
      422,
      'error',
      'SQL_UNRESOLVABLE',
      "I couldn't turn that into a valid lookup. Try naming a SKU, product, zone or category.",
    );
  }
  if (err instanceof LlmError) {
    audit('llm_error', { requestId, reason: err.message });
    return send(502, 'error', 'LLM_UNAVAILABLE', 'The language model is unavailable. Please try again shortly.');
  }

  console.error(JSON.stringify({ ts: new Date().toISOString(), event: 'unhandled_error', requestId, stack: err.stack }));
  return send(500, 'error', 'INTERNAL', 'Unexpected server error.');
});

const server = app.listen(config.port, () => {
  console.log(`WMS chatbot listening on http://localhost:${config.port} (model: ${config.llm.model})`);
});

const shutdown = () => {
  server.close(() => {
    db.close();
    process.exit(0);
  });
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);