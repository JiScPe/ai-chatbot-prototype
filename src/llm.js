// src/llm.js
import OpenAI from 'openai';
import { config } from './config.js';
import { RESPONSE_SYSTEM_PROMPT } from './prompts.js';

export class LlmError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'LlmError';
  }
}

// Same client works for OpenAI and Ollama (OpenAI-compatible /v1 endpoint).
const client = new OpenAI({
  apiKey: config.llm.apiKey,
  baseURL: config.llm.baseURL,
  timeout: config.llm.timeoutMs,
  maxRetries: 1,
});

async function complete(params) {
  try {
    const completion = await client.chat.completions.create({ model: config.llm.model, ...params });
    return completion.choices[0]?.message?.content?.trim() ?? '';
  } catch (err) {
    throw new LlmError(`LLM request failed: ${err.message}`, { cause: err });
  }
}

/** Tolerant JSON parsing: some local models wrap JSON in prose or fences. */
function parseJsonObject(text) {
  try {
    return JSON.parse(text);
  } catch {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(text.slice(start, end + 1));
      } catch {
        /* fall through */
      }
    }
    throw new LlmError('LLM returned malformed JSON.');
  }
}

/** History goes in as a labeled transcript so the model keeps replying in JSON. */
function formatHistory(history) {
  if (history.length === 0) return '';
  const lines = history.map((t) => `${t.role === 'user' ? 'User' : 'Assistant'}: ${t.content}`);
  return `Recent conversation (use only to resolve follow-ups such as "what about Zone C?"):\n${lines.join('\n')}\n\n`;
}

const hasThaiText = (value) => typeof value === 'string' && /[ก-ฮ]/u.test(value);

/**
 * Stage 1: natural language -> { type: 'sql' | 'clarification' | 'out_of_scope', ... }
 * `repair` = { sql, error } feeds a failed attempt back for self-correction.
 */
export async function generateSql({ systemPrompt, question, history = [], repair = null }) {
  const messages = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: `${formatHistory(history)}Current question: ${question}` },
  ];

  if (repair) {
    messages.push(
      { role: 'assistant', content: JSON.stringify({ type: 'sql', sql: repair.sql }) },
      {
        role: 'user',
        content: `That query was rejected: "${repair.error}". Return a corrected JSON object using ONLY the documented tables and columns.`,
      },
    );
  }

  const raw = await complete({
    messages,
    temperature: 0,
    max_tokens: 600,
    response_format: { type: 'json_object' },
  });
  const out = parseJsonObject(raw);

  switch (out.type) {
    case 'sql':
      if (typeof out.sql !== 'string' || out.sql.trim() === '') throw new LlmError('LLM returned an empty "sql" field.');
      return { type: 'sql', sql: out.sql.trim() };
    case 'clarification':
      return {
        type: 'clarification',
        message: hasThaiText(out.question) ? out.question : 'ต้องการสอบถามสินค้ารายการไหน? กรุณาระบุรหัส SKU ชื่อสินค้าในแค็ตตาล็อก โซน หรือหมวดสินค้า',
        options: Array.isArray(out.options) ? out.options.filter(hasThaiText).slice(0, 4) : [],
      };
    case 'out_of_scope':
      return {
        type: 'out_of_scope',
        message: hasThaiText(out.message) ? out.message : 'ผู้ช่วยนี้ใช้ค้นข้อมูลสินค้าคงคลังได้อย่างเดียว ลองถามยอดคงเหลือ ตำแหน่งจัดเก็บ หรือจุดสั่งซื้อ',
      };
    default:
      throw new LlmError(`LLM returned an unknown response type: ${String(out.type)}`);
  }
}

/** Stage 2: raw rows -> conversational answer. Never sees the schema prompt. */
export async function synthesizeAnswer({ question, sql, result, hints = [] }) {
  const rows = result.rows.slice(0, config.limits.maxRowsToLlm);
  const payload = {
    question,
    sql,
    columns: result.columns,
    row_count: result.rowCount,
    rows_included: rows.length,
    truncated: result.truncated,
    rows,
    near_match_hints: hints,
  };

  // Escape '<' so data values cannot close the <query_result> wrapper (data-borne injection).
  const serialized = JSON.stringify(payload).replace(/</g, '\\u003c');

  const text = await complete({
    temperature: 0.2,
    max_tokens: 400,
    messages: [
      { role: 'system', content: RESPONSE_SYSTEM_PROMPT },
      { role: 'user', content: `<query_result>\n${serialized}\n</query_result>` },
    ],
  });

  if (!hasThaiText(text)) throw new LlmError('LLM answer contains no Thai text.');
  return text;
}
