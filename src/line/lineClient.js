// src/line/lineClient.js
// Minimal LINE Messaging API client using Node 18+ native fetch.
import { randomUUID } from 'node:crypto';
import { config } from '../config.js';

export class LineApiError extends Error {
  constructor(status, body) {
    super(`LINE API ${status}: ${body}`);
    this.name = 'LineApiError';
    this.status = status;
    this.body = body;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function callLine(pathname, payload, extraHeaders = {}) {
  const res = await fetch(`${config.line.apiBase}${pathname}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.line.channelAccessToken}`,
      ...extraHeaders,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new LineApiError(res.status, await res.text().catch(() => ''));
}

/** Reply API: free of charge, single-use token, max 5 messages. */
export function replyMessage(replyToken, messages) {
  return callLine('/v2/bot/message/reply', { replyToken, messages: messages.slice(0, 5) });
}

/**
 * Push API: counts against the monthly message quota.
 * X-Line-Retry-Key makes retries idempotent. 409 = already accepted.
 */
export async function pushMessage(to, messages, retryKey = randomUUID()) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await callLine('/v2/bot/message/push', { to, messages: messages.slice(0, 5) }, { 'X-Line-Retry-Key': retryKey });
      return;
    } catch (err) {
      if (err instanceof LineApiError && err.status === 409) return; // duplicate retry: already delivered
      const transient = !(err instanceof LineApiError) || err.status === 429 || err.status >= 500;
      if (!transient || attempt >= 1) throw err;
      await sleep(1_000);
    }
  }
}

/** Typing-style loading indicator (1:1 chats only). Seconds: 5–60, multiples of 5. */
export function showLoadingAnimation(chatId, loadingSeconds = 20) {
  return callLine('/v2/bot/chat/loading/start', { chatId, loadingSeconds });
}