// src/config.js
import 'dotenv/config';

export const config = Object.freeze({
  port: Number(process.env.PORT) || 3000,
  dbPath: process.env.DB_PATH || './data/wms.db',
  llm: Object.freeze({
    apiKey: process.env.OPENROUTER_API_KEY || 'ollama',
    baseURL: process.env.LLM_BASE_URL || 'https://openrouter.ai/api/v1',
    model: process.env.LLM_MODEL || 'nvidia/nemotron-3-ultra-550b-a55b:free',
    timeoutMs: Number(process.env.LLM_TIMEOUT_MS) || 30_000,
  }),
  limits: Object.freeze({
    maxQuestionChars: 500,
    maxHistoryTurns: 6,
    maxSqlChars: 4000,
    maxRows: 200,         // hard cap on rows read from SQLite
    maxRowsToLlm: 50,     // rows forwarded to the synthesis LLM
    maxRepairAttempts: 1, // re-prompts after a retriable SQL error
  }),
});
