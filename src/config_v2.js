// src/config.js
import 'dotenv/config';

/** Parse a comma-separated env var into a Set of trimmed, non-empty values. */
const csvSet = (value) =>
  new Set((value || '').split(',').map((s) => s.trim()).filter(Boolean));

export const config = Object.freeze({
  port: Number(process.env.PORT) || 3000,
  dbPath: process.env.DB_PATH || './data/wms.db',
  llm: Object.freeze({
    apiKey: process.env.OPENAI_API_KEY || 'ollama',
    baseURL: process.env.LLM_BASE_URL || undefined,
    model: process.env.LLM_MODEL || 'gpt-4o-mini',
    timeoutMs: Number(process.env.LLM_TIMEOUT_MS) || 30_000,
  }),
  limits: Object.freeze({
    maxQuestionChars: 500,
    maxHistoryTurns: 6,
    maxSqlChars: 4000,
    maxRows: 200,
    maxRowsToLlm: 50,
    maxRepairAttempts: 1,
  }),
  line: Object.freeze({
    enabled: Boolean(process.env.LINE_CHANNEL_SECRET && process.env.LINE_CHANNEL_ACCESS_TOKEN),
    channelSecret: process.env.LINE_CHANNEL_SECRET || '',
    channelAccessToken: process.env.LINE_CHANNEL_ACCESS_TOKEN || '',
    apiBase: 'https://api.line.me',
    allowAll: process.env.LINE_ALLOW_ALL === 'true',
    allowedUserIds: csvSet(process.env.LINE_ALLOWED_USER_IDS),
    allowedGroupIds: csvSet(process.env.LINE_ALLOWED_GROUP_IDS),
    showSql: process.env.LINE_SHOW_SQL === 'true',
    rateLimitPerMinute: Number(process.env.LINE_RATE_LIMIT_PER_MIN) || 10,
    sessionTtlMs: 30 * 60_000,
  }),
});