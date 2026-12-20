import { query } from '../../../lib/db.js';
import { asyncHandler, readRawBody, sendError, sendJson } from '../../../lib/http.js';
import { flowdaySignatureIsValid, stableDeliveryId } from '../../../lib/webhook-security.js';

async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('allow', 'POST');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 POST 请求');
  }

  const rawBody = await readRawBody(req, { limitBytes: 1_000_000 });
  const secret = process.env.WEBHOOK_SECRET || process.env.APP_SECRET;
  const signature = req.headers['x-flowday-signature'];

  if (!flowdaySignatureIsValid(rawBody, signature, secret)) {
    await query(
      `INSERT INTO webhook_events (provider, delivery_id, event_type, signature_valid, status, payload)
       VALUES ('generic', $1, $2, false, 'failed', $3::jsonb)
       ON CONFLICT (provider, delivery_id) DO NOTHING`,
      [
        stableDeliveryId('invalid', rawBody, req.headers['x-delivery-id']),
        String(req.headers['x-event-type'] || 'unknown').slice(0, 100),
        JSON.stringify({ raw: rawBody.slice(0, 50_000) })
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

  await query(
    `INSERT INTO webhook_events (provider, delivery_id, event_type, signature_valid, status, headers, payload, processed_at)
     VALUES ('generic', $1, $2, true, 'received', $3::jsonb, $4::jsonb, now())
     ON CONFLICT (provider, delivery_id) DO NOTHING`,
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

  return sendJson(res, 200, { ok: true, deliveryId });
}

export default asyncHandler(handler);
