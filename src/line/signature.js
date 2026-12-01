// src/line/signature.js
import crypto from 'node:crypto';

/**
 * Verify LINE's x-line-signature: base64(HMAC-SHA256(channelSecret, rawBody)).
 * Must run on the raw bytes. Re-serialized JSON will not match.
 */
export function verifySignature(rawBody, signature, channelSecret) {
  if (!Buffer.isBuffer(rawBody) || typeof signature !== 'string' || !channelSecret) return false;

  const expected = crypto.createHmac('sha256', channelSecret).update(rawBody).digest();
  const received = Buffer.from(signature, 'base64');

  // Length check first: timingSafeEqual throws on unequal lengths.
  return received.length === expected.length && crypto.timingSafeEqual(received, expected);
}