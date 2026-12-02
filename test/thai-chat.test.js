import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const secret = 'test-line-secret';
const stockSql = "SELECT SUM(i.quantity) AS total_units FROM inventory i JOIN products p ON p.id = i.product_id WHERE p.sku = 'SKU-1002'";
const zoneSql = "SELECT SUM(i.quantity) AS total_units FROM inventory i JOIN products p ON p.id = i.product_id JOIN locations l ON l.id = i.location_id WHERE p.sku = 'SKU-1002' AND l.warehouse_zone = 'B'";
const clarification = {
  type: 'clarification',
  question: 'คุณหมายถึงสินค้ารายการไหน ระบุ SKU หรือชื่อในระบบได้ไหม',
  options: ['เช็กสต็อก SKU-1002'],
};

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function close(server) {
  const closed = once(server, 'close');
  server.close();
  server.closeAllConnections();
  await closed;
}

async function waitFor(predicate, failureMessage) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const value = await predicate();
    if (value) return value;
    await delay(50);
  }
  assert.fail(typeof failureMessage === 'function' ? failureMessage() : failureMessage);
}

function modelResponse(call) {
  const { messages } = call;
  const input = messages.at(-1).content;
  if (input.startsWith('<query_result>')) {
    const result = JSON.parse(input.split('\n')[1]);
    if (result.question.includes('ทดสอบข้อความสำรอง')) return 'There are 140 units left.';
    if (result.row_count === 0) return 'ไม่พบข้อมูลที่ตรงกับคำค้น';
    if (result.question.includes('บรรจุภัณฑ์')) return 'พบสินค้าในหมวดบรรจุภัณฑ์';
    return 'SKU-1002 มียอดคงเหลือ ' + result.rows[0].total_units + ' หน่วย';
  }

  const question = input.split('\n').at(-1);
  let sql = stockSql;
  if (question.includes('What about Zone B?')) sql = zoneSql;
  if (question.includes('บรรจุภัณฑ์')) {
    sql = "SELECT p.sku, p.name FROM products p WHERE p.category = 'Packaging' ORDER BY p.sku LIMIT 100";
  }
  if (question.includes('กล่องลูกฟัง')) return JSON.stringify(clarification);
  if (question.includes('ลบสต็อก')) {
    return JSON.stringify({ type: 'out_of_scope', message: 'ค้นข้อมูลคลังได้แบบอ่านอย่างเดียว' });
  }
  if (question.includes('ทดสอบการตรวจ SQL')) {
    return JSON.stringify({ type: 'sql', sql: 'UPDATE inventory SET quantity = 0' });
  }
  if (question.includes('SKU-9999')) sql = "SELECT p.sku FROM products p WHERE p.sku = 'SKU-9999'";
  return JSON.stringify({ type: 'sql', sql });
}

async function setup(t, { line = false, customCategories = false } = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'wms-thai-test-'));
  let stopChild;
  let stopUpstream;
  t.after(async () => {
    await stopChild?.();
    await stopUpstream?.();
    await rm(directory, { recursive: true, force: true });
  });

  const modelCalls = [];
  const lineCalls = [];
  const upstream = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (request.url === '/v1/chat/completions') {
      modelCalls.push(payload);
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ choices: [{ message: { content: modelResponse(payload) } }] }));
      return;
    }
    lineCalls.push({ url: request.url, ...payload });
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end('{}');
  });
  const upstreamPort = await listen(upstream);
  stopUpstream = () => close(upstream);

  const portProbe = createServer();
  const port = await listen(portProbe);
  await close(portProbe);
  const origin = 'http://127.0.0.1:' + port;
  const environment = {
    ...process.env,
    PORT: String(port),
    DB_PATH: path.join(directory, 'wms.db'),
    OPENROUTER_API_KEY: 'test-only',
    LLM_BASE_URL: 'http://127.0.0.1:' + upstreamPort + '/v1',
    LLM_MODEL: 'wms-test-model',
    LINE_CHANNEL_SECRET: line ? secret : '',
    LINE_CHANNEL_ACCESS_TOKEN: line ? 'test-line-token' : '',
    LINE_ALLOW_ALL: 'false',
    LINE_ALLOWED_USER_IDS: 'user1',
    LINE_ALLOWED_GROUP_IDS: 'group1',
    LINE_RATE_LIMIT_PER_MIN: '10',
    LINE_SHOW_SQL: 'false',
  };
  execFileSync(process.execPath, ['scripts/seed.js'], { cwd: root, env: environment });
  if (customCategories) {
    const db = new Database(environment.DB_PATH);
    db.prepare("UPDATE products SET category = 'Custom Category' WHERE category = 'Safety'").run();
    db.close();
  }

  const preload = path.join(directory, 'line-fetch.cjs');
  await writeFile(preload, [
    'const originalFetch = globalThis.fetch;',
    'globalThis.fetch = (input, init) => {',
    '  const url = new URL(input);',
    "  if (url.origin === 'https://api.line.me') {",
    '    url.protocol = "http:";',
    '    url.host = "127.0.0.1:' + upstreamPort + '";',
    '  }',
    '  return originalFetch(url, init);',
    '};',
  ].join('\n'));
  const child = spawn(process.execPath, ['--require', preload, 'src/server.js'], {
    cwd: root,
    env: environment,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverOutput = '';
  child.stdout.on('data', (data) => { serverOutput += data; });
  child.stderr.on('data', (data) => { serverOutput += data; });
  const exited = once(child, 'exit');
  stopChild = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
  };
  await waitFor(async () => {
    if (child.exitCode !== null) assert.fail(serverOutput);
    try {
      return (await fetch(origin)).ok;
    } catch {
      return false;
    }
  }, () => 'App did not start: ' + serverOutput);
  return { origin, modelCalls, lineCalls };
}

async function ask(origin, question, history = []) {
  const response = await fetch(origin + '/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question, history }),
  });
  assert.equal(response.status, 200);
  return response.json();
}

async function sendWebhook(origin, events, signingSecret = secret) {
  const body = JSON.stringify({ events });
  const signature = createHmac('sha256', signingSecret).update(body).digest('base64');
  return fetch(origin + '/webhooks/line', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-line-signature': signature },
    body,
  });
}

function event(text, id, source = { type: 'user', userId: 'user1' }, mention) {
  return {
    type: 'message',
    mode: 'active',
    webhookEventId: id,
    replyToken: id,
    source,
    message: { type: 'text', text, ...(mention && { mention }) },
  };
}

test('web chat answers in Thai, applies the WMS vocabulary and keeps read-only behavior', async (t) => {
  const { origin, modelCalls } = await setup(t);

  const page = await (await fetch(origin)).text();
  assert.match(page, /ผู้ช่วยคลังสินค้า/);
  assert.equal((await sendWebhook(origin, [])).status, 404);

  const question = 'เช็กสต็อก SKU-1002';
  const stock = await ask(origin, question);
  assert.equal(stock.type, 'answer');
  assert.equal(stock.data.rows[0].total_units, 140);
  assert.match(stock.answer, /ยอดคงเหลือ 140 หน่วย/);
  assert.deepEqual(Object.keys(stock.meta).sort(), ['latencyMs', 'model', 'repairAttempts']);
  const followUp = await ask(origin, 'What about Zone B?', [
    { role: 'user', content: question },
    { role: 'assistant', content: stock.answer },
  ]);
  assert.equal(followUp.data.rows[0].total_units, 20);
  assert.match(followUp.answer, /ยอดคงเหลือ 20 หน่วย/);
  assert.match(modelCalls[2].messages[1].content, /เช็กสต็อก SKU-1002/);
  assert.match(modelCalls[3].messages[0].content, /Thai|ภาษาไทย/i);

  const category = await ask(origin, 'ขอดูสินค้าหมวดบรรจุภัณฑ์');
  assert.deepEqual(category.data.rows.map(({ sku }) => sku), ['SKU-1001', 'SKU-1002', 'SKU-1004', 'SKU-1010']);
  assert.match(category.answer, /บรรจุภัณฑ์/);
  const categoryPrompt = modelCalls[4].messages[0].content;
  assert.match(categoryPrompt, /บรรจุภัณฑ์/u);
  assert.match(categoryPrompt, /Packaging/u);

  const previousCalls = modelCalls.length;
  const unclear = await ask(origin, 'กล่องลูกฟังเหลือเท่าไหร่');
  assert.equal(unclear.type, 'clarification');
  assert.match(unclear.answer, /ระบุ SKU/);
  assert.deepEqual(unclear.options, clarification.options);
  assert.equal(unclear.sql, null);
  assert.equal(modelCalls.length, previousCalls + 1);

  const writeRequest = await ask(origin, 'ลบสต็อกทั้งหมด');
  assert.equal(writeRequest.type, 'out_of_scope');
  assert.match(writeRequest.answer, /อ่านอย่างเดียว/);
  assert.equal(writeRequest.data, null);

  const empty = await ask(origin, 'หา SKU-9999');
  assert.equal(empty.data.rowCount, 0);
  assert.match(empty.answer, /ไม่พบข้อมูล/);

  const blocked = await fetch(origin + '/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question: 'ทดสอบการตรวจ SQL' }),
  });
  assert.equal(blocked.status, 422);
  const blockedBody = await blocked.json();
  assert.equal(blockedBody.type, 'blocked');
  assert.equal(blockedBody.error.code, 'SQL_NOT_SELECT');
  assert.match(blockedBody.error.message, /อ่าน.*อย่างเดียว/);

  const fallback = await ask(origin, 'ทดสอบข้อความสำรอง SKU-1002');
  assert.equal(fallback.data.rows[0].total_units, 140);
  assert.match(fallback.answer, /[\u0e01-\u0e5b]/);
  assert.doesNotMatch(fallback.answer, /There are/);
});

test('signed LINE chats share Thai inventory answers and accept Thai and English commands', async (t) => {
  const { origin, modelCalls, lineCalls } = await setup(t, { line: true, customCategories: true });
  const group = { type: 'group', groupId: 'group1', userId: 'user1' };
  const waitForReply = (id) => waitFor(
    () => lineCalls.find((call) => call.replyToken === id)?.messages[0],
    'LINE reply missing: ' + id,
  );
  const send = async (events) => {
    assert.equal((await sendWebhook(origin, events)).status, 200);
  };

  assert.equal((await sendWebhook(origin, [event('ช่วยเหลือ', 'wrong-signature')], 'wrong')).status, 401);
  const denied = { type: 'group', groupId: 'not-allowed', userId: 'user1' };
  await send([event('/wms ช่วยเหลือ', 'denied', denied)]);
  assert.match((await waitForReply('denied')).text, /สิทธิ์/);

  await send([
    event('ช่วยเหลือ', 'thai-help'),
    event('/HELP', 'english-help'),
  ]);
  assert.match((await waitForReply('thai-help')).text, /ช่วยเหลือ/);
  assert.match((await waitForReply('english-help')).text, /ช่วยเหลือ/);
  assert.equal(modelCalls.length, 0);
  assert.equal(lineCalls.some((call) => call.replyToken === 'wrong-signature'), false);

  await send([event('เช็กสต็อก SKU-1002', 'first-question')]);
  assert.match((await waitForReply('first-question')).text, /ยอดคงเหลือ 140 หน่วย/);
  const systemPrompt = modelCalls[0].messages[0].content;
  assert.match(systemPrompt, /Custom Category/);
  assert.doesNotMatch(systemPrompt, /อุปกรณ์ความปลอดภัย/);

  await send([event('What about Zone B?', 'follow-up')]);
  assert.match((await waitForReply('follow-up')).text, /ยอดคงเหลือ 20 หน่วย/);
  assert.match(modelCalls[2].messages[1].content, /เช็กสต็อก SKU-1002/);

  const previousCalls = modelCalls.length;
  await send([event('/ล้างประวัติ', 'thai-reset'), event('reset', 'english-reset')]);
  assert.match((await waitForReply('thai-reset')).text, /ล้าง/);
  assert.match((await waitForReply('english-reset')).text, /ล้าง/);
  assert.equal(modelCalls.length, previousCalls);
  await send([event('ตรวจ SKU-1002', 'after-reset')]);
  await waitForReply('after-reset');
  assert.doesNotMatch(modelCalls[previousCalls].messages[1].content, /What about Zone B/);

  const mention = { mentionees: [{ isSelf: true, index: 0, length: 4 }] };
  await send([
    event('เช็กสต็อก SKU-1002', 'group-chatter', group),
    event('@wms กล่องลูกฟังอยู่ไหน', 'group-clarification', group, mention),
  ]);
  const groupReply = await waitForReply('group-clarification');
  assert.equal(lineCalls.some((call) => call.replyToken === 'group-chatter'), false);
  const quickReplyText = groupReply.quickReply.items[0].action.text;
  assert.match(quickReplyText, /^\/wms\s+เช็กสต็อก SKU-1002$/u);
  await send([event(quickReplyText, 'group-quick-reply', group)]);
  assert.match((await waitForReply('group-quick-reply')).text, /ยอดคงเหลือ 140 หน่วย/);
});

