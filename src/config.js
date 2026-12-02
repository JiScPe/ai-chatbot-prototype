// src/config.js
import 'dotenv/config';

const csvSet = (value) =>
  new Set((value || '').split(',').map((s) => s.trim()).filter(Boolean));

const channelSecret = process.env.LINE_CHANNEL_SECRET?.trim() || '';
const channelAccessToken = process.env.LINE_CHANNEL_ACCESS_TOKEN?.trim() || '';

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
  line: Object.freeze({
    enabled: Boolean(channelSecret && channelAccessToken),
    channelSecret,
    channelAccessToken,
    apiBase: 'https://api.line.me',
    allowAll: process.env.LINE_ALLOW_ALL === 'true',
    allowedUserIds: csvSet(process.env.LINE_ALLOWED_USER_IDS),
    allowedGroupIds: csvSet(process.env.LINE_ALLOWED_GROUP_IDS),
    showSql: process.env.LINE_SHOW_SQL === 'true',
    rateLimitPerMinute: Number(process.env.LINE_RATE_LIMIT_PER_MIN) || 10,
    sessionTtlMs: 30 * 60_000,
  }),
});
