// src/server.js
import express from 'express';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { db } from './db.js';
import { sanitizeInput, answerQuestion, toClientError } from './chatService.js';
import { createLineWebhookRouter } from './line/webhook.js';

const app = express();
app.disable('x-powered-by');

// LINE webhook MUST be mounted before express.json(): signature verification
// needs the exact raw request bytes.
if (config.line.enabled) {
  app.use('/webhooks/line', createLineWebhookRouter());
  console.log('LINE webhook enabled at POST /webhooks/line');
} else {
  console.warn('LINE integration disabled: set LINE_CHANNEL_SECRET and LINE_CHANNEL_ACCESS_TOKEN.');
}

app.use(express.json({ limit: '16kb' }));
app.use(express.static(path.join(path.dirname(fileURLToPath(import.meta.url)), '../public')));

app.post('/api/chat', async (req, res, next) => {
  const requestId = randomUUID();
  try {
    const input = sanitizeInput(req.body ?? {});
    const envelope = await answerQuestion({ ...input, requestId, channel: 'web' });
    res.json(envelope);
  } catch (err) {
    err.requestId ??= requestId;
    next(err);
  }
});

app.use('/api', (req, res) => {
  res.status(404).json({ type: 'error', error: { code: 'NOT_FOUND', message: 'ไม่พบเส้นทาง API นี้' } });
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, _next) => {
  if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') {
    return res.status(err.status ?? 400).json({
      requestId: randomUUID(),
      type: 'error',
      error: { code: 'INVALID_JSON', message: 'กรุณาส่งคำขอในรูปแบบ JSON ที่ถูกต้อง ขนาดไม่เกิน 16 KB' },
    });
  }
  const e = toClientError(err);
  return res.status(e.status).json({ requestId: e.requestId, type: e.type, error: { code: e.code, message: e.message } });
});

const server = app.listen(config.port, () => {
  console.log(`WMS chatbot listening on http://localhost:${config.port} (model: ${config.llm.model})`);
});

const shutdown = () => server.close(() => { db.close(); process.exit(0); });
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);