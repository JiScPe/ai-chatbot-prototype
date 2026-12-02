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
    throw new InputError('INVALID_QUESTION', 'กรุณาพิมพ์คำถามเกี่ยวกับสินค้าคงคลังอย่างน้อย 2 ตัวอักษร');
  }
  if (q.length > maxQuestionChars) {
    throw new InputError('QUESTION_TOO_LONG', `กรุณาพิมพ์คำถามไม่เกิน ${maxQuestionChars} ตัวอักษร`);
  }

  const turns = (Array.isArray(history) ? history : [])
    .filter((t) => t && (t.role === 'user' || t.role === 'assistant') && typeof t.content === 'string')
    .slice(-maxHistoryTurns)
    .map((t) => ({ role: t.role, content: stripControlChars(t.content).slice(0, 1000) }));

  return { question: q, history: turns };
}

/** Deterministic answer used when the synthesis LLM is unavailable. */
function fallbackAnswer({ rowCount, truncated, rows, columns }) {
  if (rowCount === 0) return 'ไม่พบข้อมูลที่ตรงกับคำถาม';
  if (rowCount === 1) {
    const values = columns.map((column) => `${column}: ${rows[0][column] ?? '—'}`);
    return `พบข้อมูล 1 รายการ\n${values.join('\n')}`;
  }
  return truncated ? `แสดงผล ${rowCount} รายการแรก` : `พบข้อมูล ${rowCount} รายการ`;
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
    return out(422, 'blocked', err.code, 'ผู้ช่วยนี้อ่านข้อมูลคลังสินค้าได้อย่างเดียว กรุณาถามเกี่ยวกับยอดคงเหลือหรือตำแหน่งจัดเก็บ');
  }
  if (isSqlError) {
    audit('sql_unresolvable', { requestId, code: err.code, reason: err.message, sql: err.sql });
    return out(422, 'error', 'SQL_UNRESOLVABLE', 'ค้นหาข้อมูลตามคำถามนี้ไม่ได้ ลองระบุรหัส SKU ชื่อสินค้า โซน หรือหมวดสินค้า');
  }
  if (err instanceof LlmError) {
    audit('llm_error', { requestId, reason: err.message });
    return out(502, 'error', 'LLM_UNAVAILABLE', 'ขณะนี้โมเดลภาษายังไม่พร้อมใช้งาน กรุณาลองอีกครั้งในสักครู่');
  }

  console.error(JSON.stringify({ ts: new Date().toISOString(), event: 'unhandled_error', requestId, stack: err?.stack }));
  return out(500, 'error', 'INTERNAL', 'เซิร์ฟเวอร์เกิดข้อผิดพลาด กรุณาลองอีกครั้ง');
}
