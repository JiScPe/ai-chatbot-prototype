// test/line.test.js  (run: node --test)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { verifySignature } from '../src/line/signature.js';
import { quickReply, resultTableFlex, toLineMessages } from '../src/line/lineMessages.js';

const SECRET = 'test-channel-secret';
const sign = (buf) => crypto.createHmac('sha256', SECRET).update(buf).digest('base64');

test('accepts a valid LINE signature', () => {
  const body = Buffer.from('{"destination":"U0","events":[]}');
  assert.equal(verifySignature(body, sign(body), SECRET), true);
});

test('rejects tampered body, missing signature and non-buffer input', () => {
  const body = Buffer.from('{"events":[]}');
  const sig = sign(body);
  assert.equal(verifySignature(Buffer.from('{"events":[{}]}'), sig, SECRET), false);
  assert.equal(verifySignature(body, undefined, SECRET), false);
  assert.equal(verifySignature('{"events":[]}', sig, SECRET), false);
});

test('quick reply respects LINE limits', () => {
  const options = Array.from({ length: 20 }, (_, i) => ({ label: `A very long option label ${i}`, text: `q${i}` }));
  const qr = quickReply(options);
  assert.equal(qr.items.length, 13);
  assert.ok(qr.items.every((item) => item.action.label.length <= 20));
});

test('flex table never emits empty text components', () => {
  const flex = resultTableFlex(
    { columns: ['sku', 'name'], rows: [{ sku: 'SKU-1009', name: null }, { sku: 'SKU-1001', name: '' }], rowCount: 2, truncated: false },
    'answer',
  );
  const texts = JSON.stringify(flex).match(/"text":"[^"]*"/g);
  assert.ok(texts.every((t) => t !== '"text":""'));
});

test('clarification envelope becomes text + quick replies', () => {
  const msgs = toLineMessages({ type: 'clarification', answer: 'Which item?', options: ['Zone A', 'Zone B'] });
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].quickReply.items.length, 2);
});