import crypto from 'node:crypto';
import { query } from '../../../lib/db.js';
import { asyncHandler, readRawBody, sendError, sendJson } from '../../../lib/http.js';
import { flowdaySignatureIsValid, stableDeliveryId } from '../../../lib/webhook-security.js';
import { getOwnerUserId } from '../../../lib/github.js';
import { summarizeGenericEvent, upsertInboxEvent } from '../../../lib/inbox.js';

async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('allow', 'POST');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 POST 请求');
  }

  const rawBody = await readRawBody(req, { limitBytes: 1_000_000 });
  const secret = process.env.WEBHOOK_SECRET;
  const signature = req.headers['x-flowday-signature'];

  if (!secret || !flowdaySignatureIsValid(rawBody, signature, secret)) {
    const bodyHash = crypto.createHash('sha256').update(rawBody).digest('hex');
    const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
    const ipHash = crypto.createHash('sha256').update(`${secret || 'invalid'}:${ip}`).digest('hex').slice(0, 24);
    await query(
      `INSERT INTO webhook_events (provider, delivery_id, event_type, signature_valid, status, headers, payload)
       VALUES ('generic', $1, $2, false, 'failed', $3::jsonb, $4::jsonb)
       ON CONFLICT (provider, delivery_id) DO NOTHING`,
      [
        stableDeliveryId('invalid', rawBody, req.headers['x-delivery-id']),
        String(req.headers['x-event-type'] || 'unknown').slice(0, 100),
        JSON.stringify({ ipHash, userAgent: String(req.headers['user-agent'] || '').slice(0, 160) }),
        JSON.stringify({ bytes: rawBody.length, bodySha256: bodyHash, preview: rawBody.slice(0, 200).toString('utf8') })
      ]
    ).catch(() => {});

    return sendError(res, 401, 'INVALID_SIGNATURE', 'Webhook 签名无效。');
  }

  let payload = {};
  try {
    payload = rawBody ? JSON.parse(rawBody) : {};
  } catch {
    payload = { raw: rawBody.slice(0, 50_000) };
  }

  const deliveryId = stableDeliveryId('generic', rawBody, req.headers['x-delivery-id']);
  const eventType = String(req.headers['x-event-type'] || payload.type || 'event').slice(0, 100);

  const received = await query(
    `INSERT INTO webhook_events (provider, delivery_id, event_type, signature_valid, status, headers, payload, processed_at)
     VALUES ('generic', $1, $2, true, 'received', $3::jsonb, $4::jsonb, now())
     ON CONFLICT (provider, delivery_id) DO NOTHING
     RETURNING id`,
    [
      deliveryId,
      eventType,
      JSON.stringify({
        'x-event-type': eventType,
        'user-agent': req.headers['user-agent'] || null
      }),
      JSON.stringify(payload)
    ]
  );

  if (received.rowCount === 0) {
    return sendJson(res, 200, { ok: true, duplicate: true, deliveryId });
  }

  const userId = await getOwnerUserId();
  if (userId) {
    const summary = summarizeGenericEvent(eventType, payload);
    const fingerprintInput = req.headers['x-event-fingerprint'] || payload.fingerprint || payload.dedupeKey;
    await upsertInboxEvent(query, userId, {
      source: 'generic',
      eventType,
      severity: summary.severity,
      title: summary.title,
      summary: summary.summary,
      url: summary.url,
      repoFullName: payload.repository?.full_name || payload.repo || null,
      payload: {
        ...payload,
        deliveryId,
        headers: { 'x-event-type': eventType }
      },
      ...(fingerprintInput ? { fingerprint: `generic:${String(fingerprintInput).slice(0, 180)}` } : {})
    });
  }

  await query(
    `UPDATE webhook_events SET status='processed', processed_at=now() WHERE id=$1`,
    [received.rows[0].id]
  );

  return sendJson(res, 200, { ok: true, deliveryId });
}

export default asyncHandler(handler);
