// src/chatService.js
// Channel-agnostic Text-to-SQL pipeline shared by the web API and the LINE webhook.
import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import { runReadOnlyQuery, findNearMatches, getDomainValues, QueryExecutionError } from './db.js';
import { validateSql, SqlValidationError } from './sqlValidator.js';
import { generateSql, synthesizeAnswer, LlmError } from './llm.js';
import { buildSqlSystemPrompt } from './prompts.js';

export class InputError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'InputError';
    this.code = code;
  }
}

/** Structured JSON-lines audit log. */
export const audit = (event, data) =>
  console.log(JSON.stringify({ ts: new Date().toISOString(), event, ...data }));

// Built once at boot: schema docs + live domain values.
const SQL_SYSTEM_PROMPT = buildSqlSystemPrompt(getDomainValues());

const stripControlChars = (s) => s.replace(/[\u0000-\u001F\u007F]+/g, ' ').trim();

/** Validate and normalize a question + history from any channel. */
export function sanitizeInput({ question, history } = {}) {
  const { maxQuestionChars, maxHistoryTurns } = config.limits;

  const q = typeof question === 'string' ? stripControlChars(question) : '';
  if (q.length < 2) {
    throw new InputError('INVALID_QUESTION', 'Please type a question about stock, locations or reorder status.');
  }
  if (q.length > maxQuestionChars) {
    throw new InputError('QUESTION_TOO_LONG', `Please keep your question under ${maxQuestionChars} characters.`);
  }

  const turns = (Array.isArray(history) ? history : [])
    .filter((t) => t && (t.role === 'user' || t.role === 'assistant') && typeof t.content === 'string')
    .slice(-maxHistoryTurns)
    .map((t) => ({ role: t.role, content: stripControlChars(t.content).slice(0, 1000) }));

  return { question: q, history: turns };
}

/** Deterministic answer used when the synthesis LLM is unavailable. */
function fallbackAnswer({ rowCount, truncated }) {
  if (rowCount === 0) return 'No matching records were found for that question.';
  return `I found ${rowCount}${truncated ? '+' : ''} matching record(s). See the table for details.`;
}

/**
 * Runs the full pipeline and returns the response envelope:
 * { requestId, type, answer, options, sql, data, meta }
 */
export async function answerQuestion({ question, history = [], requestId = randomUUID(), channel = 'web' }) {
  const startedAt = performance.now();
  let sql = null;
  let repairAttempts = 0;

  const meta = () => ({
    model: config.llm.model,
    channel,
    repairAttempts,
    latencyMs: Math.round(performance.now() - startedAt),
  });

  try {
    let result = null;
    let repair = null;

    // Generate -> validate -> execute, with a bounded self-repair loop
    while (result === null) {
      const generated = await generateSql({ systemPrompt: SQL_SYSTEM_PROMPT, question, history, repair });

      if (generated.type !== 'sql') {
        audit('non_sql_response', { requestId, channel, type: generated.type });
        return {
          requestId,
          type: generated.type,
          answer: generated.message,
          options: generated.options ?? [],
          sql: null,
          data: null,
          meta: meta(),
        };
      }

      sql = generated.sql;
      try {
        sql = validateSql(sql);
        result = runReadOnlyQuery(sql);
      } catch (err) {
        const retriable =
          (err instanceof SqlValidationError || err instanceof QueryExecutionError) && err.retriable;
        if (!retriable || repairAttempts >= config.limits.maxRepairAttempts) throw err;

        repairAttempts += 1;
        repair = { sql, error: err.message };
        audit('sql_repair', { requestId, channel, attempt: repairAttempts, sql, error: err.message });
      }
    }

    audit('sql_executed', { requestId, channel, sql, rowCount: result.rowCount, truncated: result.truncated });

    const hints = result.rowCount === 0 ? findNearMatches(sql) : [];

    let answer;
    try {
      answer = await synthesizeAnswer({ question, sql, result, hints });
    } catch (err) {
      audit('synthesis_failed', { requestId, channel, error: err.message });
      answer = fallbackAnswer(result);
    }

    return { requestId, type: 'answer', answer, options: [], sql, data: { ...result, hints }, meta: meta() };
  } catch (err) {
    err.requestId = requestId;
    err.sql ??= sql;
    throw err;
  }
}

/** Map any pipeline error to a stable, non-leaky client error. */
export function toClientError(err) {
  const requestId = err?.requestId ?? randomUUID();
  const out = (status, type, code, message) => ({ status, type, code, message, requestId });
  const isSqlError = err instanceof SqlValidationError || err instanceof QueryExecutionError;

  if (err instanceof InputError) return out(400, 'error', err.code, err.message);

  if (isSqlError && !err.retriable) {
    audit('sql_blocked', { requestId, code: err.code, reason: err.message, sql: err.sql });
    return out(422, 'blocked', err.code, 'Only read-only inventory lookups are allowed. Please rephrase your question.');
  }
  if (isSqlError) {
    audit('sql_unresolvable', { requestId, code: err.code, reason: err.message, sql: err.sql });
    return out(422, 'error', 'SQL_UNRESOLVABLE', "I couldn't turn that into a valid lookup. Try naming a SKU, product, zone or category.");
  }
  if (err instanceof LlmError) {
    audit('llm_error', { requestId, reason: err.message });
    return out(502, 'error', 'LLM_UNAVAILABLE', 'The language model is unavailable. Please try again shortly.');
  }

  console.error(JSON.stringify({ ts: new Date().toISOString(), event: 'unhandled_error', requestId, stack: err?.stack }));
  return out(500, 'error', 'INTERNAL', 'Unexpected server error.');
}