import crypto from 'node:crypto';
import { timingSafeEqualSecret } from './auth.js';

export function githubSignatureIsValid(rawBody, signatureHeader, secret) {
  if (!secret || !signatureHeader) return false;
  const expected = `sha256=${crypto
    .createHmac('sha256', secret)
    .update(rawBody)
    .digest('hex')}`;

  try {
    const actual = Buffer.from(String(signatureHeader));
    const wanted = Buffer.from(expected);
    return actual.length === wanted.length && crypto.timingSafeEqual(actual, wanted);
  } catch {
    return false;
  }
}

export function flowdaySignatureIsValid(rawBody, signatureHeader, secret) {
  if (!secret || !signatureHeader) return false;
  const provided = String(signatureHeader).replace(/^sha256=/, '');
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  return timingSafeEqualSecret(provided, expected);
}

export function stableDeliveryId(prefix, rawBody, headerValue) {
  if (headerValue) return String(headerValue).slice(0, 200);
  const hash = crypto.createHash('sha256').update(rawBody).digest('hex');
  return `${prefix}_${hash.slice(0, 32)}`;
}
