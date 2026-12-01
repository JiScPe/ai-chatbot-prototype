// src/line/webhook.js
import express from 'express';
import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import { answerQuestion, sanitizeInput, toClientError, audit } from '../chatService.js';
import { verifySignature } from './signature.js';
import { replyMessage, pushMessage, showLoadingAnimation, LineApiError } from './lineClient.js';
import { textMessage, toLineMessages } from './lineMessages.js';
import { TtlMap, FixedWindowLimiter } from './memoryStore.js';

const sessions = new TtlMap({ ttlMs: config.line.sessionTtlMs });      // chatId -> history[]
const seenEvents = new TtlMap({ ttlMs: 10 * 60_000 });                 // webhookEventId dedup
const limiter = new FixedWindowLimiter({ limit: config.line.rateLimitPerMinute, windowMs: 60_000 });
const queues = new Map();                                              // chatId -> promise tail

const EXAMPLES = [
  { label: 'Stock of SKU-1002', text: 'How many units of SKU-1002 are left?' },
  { label: 'Zone B low stock', text: 'Which products in Zone B are below reorder threshold?' },
  { label: 'Where is SKU-1007', text: 'Where is SKU-1007 stored?' },
  { label: 'Out-of-stock items', text: 'Which products have zero stock?' },
];

const welcomeMessage = () =>
  textMessage(
    "Hi! I'm the WMS assistant. Ask about stock levels, bin locations and reorder status in plain language.\n\n" +
      'Commands: help, reset\nIn group chats, @mention me or start with /wms',
    EXAMPLES,
  );

/** Conversation key: group/room for shared chats, otherwise the user. */
const chatIdOf = (source) => source?.groupId ?? source?.roomId ?? source?.userId ?? null;

/** Deny-by-default: user must be allow-listed; groups/rooms must be allow-listed too. */
function isAuthorized(source) {
  const { allowAll, allowedUserIds, allowedGroupIds } = config.line;
  if (allowAll) return true;
  if (!source?.userId || !allowedUserIds.has(source.userId)) return false;
  if (source.type === 'user') return true;
  return allowedGroupIds.has(source.groupId ?? source.roomId);
}

/**
 * Returns the question text, or null when a group message isn't addressed to the bot.
 * 1:1 chats: whole text. Groups: @mention of the bot (removed) or "/wms" prefix.
 */
function extractQuestion(event) {
  const { message, source } = event;
  let text = message.text ?? '';
  if (source.type === 'user') return text.trim();

  const selfMentions = (message.mention?.mentionees ?? []).filter((m) => m.isSelf);
  if (selfMentions.length > 0) {
    // Remove from the end so earlier indexes stay valid (indexes are UTF-16, same as JS strings).
    for (const m of [...selfMentions].sort((a, b) => b.index - a.index)) {
      text = text.slice(0, m.index) + text.slice(m.index + m.length);
    }
    return text.trim();
  }

  const prefixed = text.match(/^\/wms\b\s*([\s\S]*)$/i);
  return prefixed ? prefixed[1].trim() : null;
}

/** Serialize processing per chat so answers arrive in question order. */
function enqueue(key, task) {
  const run = (queues.get(key) ?? Promise.resolve()).then(task);
  const tail = run.catch(() => {}); // keep the chain alive after a failure
  queues.set(key, tail);
  tail.then(() => {
    if (queues.get(key) === tail) queues.delete(key);
  });
  return run;
}

/**
 * Prefer the free Reply API. Fall back to Push when the reply token is expired/used
 * (slow LLM). If LINE rejects rich content, degrade to the plain-text answer.
 */
async function deliver(event, messages) {
  const chatId = chatIdOf(event.source);

  if (event.replyToken) {
    try {
      await replyMessage(event.replyToken, messages);
      return;
    } catch (err) {
      if (!(err instanceof LineApiError) || err.status !== 400) throw err;

      if (!/reply token/i.test(err.body) && messages.length > 1) {
        audit('line_rich_message_rejected', { chatId, reason: err.body });
        await replyMessage(event.replyToken, [messages[0]]);
        return;
      }
      if (!chatId) throw err;
      audit('line_reply_fallback_push', { chatId, reason: err.body });
    }
  }

  if (chatId) await pushMessage(chatId, messages);
}

async function handleTextMessage(event) {
  const { source } = event;
  const chatId = chatIdOf(source);

  const question = extractQuestion(event);
  if (question === null) return; // group chatter not addressed to the bot

  if (!isAuthorized(source)) {
    audit('line_unauthorized', { userId: source.userId ?? null, chatId, sourceType: source.type });
    const ids = [source.userId && `User ID: ${source.userId}`, source.type !== 'user' && `Chat ID: ${chatId}`]
      .filter(Boolean)
      .join('\n');
    return deliver(event, [
      textMessage(`You are not authorized to use the WMS assistant here. Ask an administrator to grant access.\n\n${ids}`),
    ]);
  }

  // Built-in commands (no LLM cost)
  const command = question.toLowerCase();
  if (command === '' || command === 'help' || command === '/help') return deliver(event, [welcomeMessage()]);
  if (command === 'reset' || command === '/reset') {
    sessions.delete(chatId);
    return deliver(event, [textMessage('Conversation context cleared. Ask me a new question.')]);
  }

  if (!limiter.tryConsume(source.userId)) {
    audit('line_rate_limited', { userId: source.userId });
    return deliver(event, [textMessage('Too many questions in a short time. Please wait a minute and try again.')]);
  }

  // Fire-and-forget: the indicator clears automatically when the answer arrives.
  if (source.type === 'user') {
    showLoadingAnimation(source.userId).catch((err) => audit('line_loading_failed', { reason: err.message }));
  }

  const requestId = randomUUID();
  let messages;

  try {
    const input = sanitizeInput({ question, history: sessions.get(chatId) ?? [] });
    const envelope = await answerQuestion({ ...input, requestId, channel: 'line' });

    sessions.set(
      chatId,
      [
        ...input.history,
        { role: 'user', content: input.question },
        { role: 'assistant', content: envelope.answer },
      ].slice(-config.limits.maxHistoryTurns),
    );

    audit('line_answered', { requestId, userId: source.userId, chatId, type: envelope.type });
    messages = toLineMessages(envelope, { showSql: config.line.showSql });
  } catch (err) {
    err.requestId ??= requestId;
    const e = toClientError(err);
    messages = [textMessage(`${e.message}\n\n(ref: ${e.requestId.slice(0, 8)})`)];
  }

  await deliver(event, messages);
}

async function handleEvent(event) {
  // Standby mode: another channel owns the conversation; never reply.
  if (event.mode && event.mode !== 'active') return;

  // Redeliveries carry the same webhookEventId: process each event once.
  if (event.webhookEventId) {
    if (seenEvents.has(event.webhookEventId)) return;
    seenEvents.set(event.webhookEventId, true);
  }

  switch (event.type) {
    case 'follow':
      return deliver(event, [welcomeMessage()]);
    case 'join':
      return deliver(event, [
        textMessage('Hi team! @mention me or start a message with /wms, e.g. "/wms where is SKU-1007?"'),
      ]);
    case 'message':
      if (event.message?.type === 'text') return handleTextMessage(event);
      if (event.source?.type === 'user') {
        return deliver(event, [textMessage('I can only read text questions. Try: "How many units of SKU-1002 are left?"')]);
      }
      return undefined; // ignore stickers/images in groups
    default:
      return undefined; // unfollow, leave, postback, etc.
  }
}

export function createLineWebhookRouter() {
  const router = express.Router();

  // Raw body parser on this route only: the HMAC is computed over exact bytes.
  router.post('/', express.raw({ type: () => true, limit: '1mb' }), (req, res) => {
    if (!verifySignature(req.body, req.get('x-line-signature'), config.line.channelSecret)) {
      audit('line_bad_signature', { ip: req.ip });
      return res.sendStatus(401);
    }

    let payload;
    try {
      payload = JSON.parse(req.body.toString('utf8'));
    } catch {
      return res.sendStatus(400);
    }

    // Acknowledge immediately; LLM work happens after the response is sent.
    // An empty events[] (console "Verify" button) also gets 200 here.
    res.sendStatus(200);

    for (const event of Array.isArray(payload.events) ? payload.events : []) {
      const key = chatIdOf(event.source) ?? 'unknown';
      enqueue(key, () => handleEvent(event)).catch((err) =>
        audit('line_event_failed', { chatId: key, eventType: event.type, error: err.message }),
      );
    }
    return undefined;
  });

  return router;
}