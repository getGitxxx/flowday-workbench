import crypto from 'node:crypto';
import { query } from '../../../lib/db.js';
import { asyncHandler, readRawBody, sendError, sendJson } from '../../../lib/http.js';
import { timingSafeEqualSecret } from '../../../lib/auth.js';
import { stableDeliveryId } from '../../../lib/webhook-security.js';
import { syncVercelDeployments } from '../../../lib/delivery-sync.js';

function validVercelSignature(rawBody, signature, secret) {
  if (!secret || !signature) return false;
  const provided = String(signature).replace(/^(sha1|sha256)=/, '');
  const sha1 = crypto.createHmac('sha1', secret).update(rawBody).digest('hex');
  const sha256 = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  return timingSafeEqualSecret(provided, sha1) || timingSafeEqualSecret(provided, sha256);
}

export default asyncHandler(async function vercelWebhook(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 POST 请求。');
  }

  const secret = process.env.VERCEL_WEBHOOK_SECRET;
  const rawBody = await readRawBody(req, { limitBytes: 2_000_000 });
  const deliveryId = stableDeliveryId('vercel', rawBody, req.headers['x-vercel-webhook-id']);
  const eventType = String(req.headers['x-vercel-event-type'] || req.headers['x-vercel-webhook-event'] || 'deployment').slice(0, 100);

  if (!validVercelSignature(rawBody, req.headers['x-vercel-signature'], secret)) {
    await query(
      `INSERT INTO webhook_events (provider, delivery_id, event_type, signature_valid, status, payload, error)
       VALUES ('vercel', $1, $2, false, 'failed', $3::jsonb, 'invalid_signature')
       ON CONFLICT (provider, delivery_id) DO NOTHING`,
      [deliveryId, eventType, JSON.stringify({ raw: rawBody.slice(0, 50_000) })]
    ).catch(() => {});
    return sendError(res, 401, 'INVALID_SIGNATURE', 'Vercel Webhook 签名无效或未配置。');
  }

  let payload = {};
  try {
    payload = JSON.parse(rawBody.toString('utf8'));
  } catch {
    return sendError(res, 400, 'INVALID_JSON', 'Webhook body 不是合法 JSON。');
  }

  const received = await query(
    `INSERT INTO webhook_events (provider, delivery_id, event_type, signature_valid, status, payload)
     VALUES ('vercel', $1, $2, true, 'received', $3::jsonb)
     ON CONFLICT (provider, delivery_id) DO NOTHING
     RETURNING id`,
    [deliveryId, eventType, JSON.stringify(payload)]
  );

  if (received.rowCount === 0) {
    return sendJson(res, 200, { ok: true, duplicate: true, deliveryId });
  }

  try {
    const result = await syncVercelDeployments({ limit: 8 });
    await query(
      `UPDATE webhook_events SET status='processed', processed_at=now() WHERE id=$1`,
      [received.rows[0].id]
    );
    return sendJson(res, 200, { ok: true, deliveryId, result });
  } catch (error) {
    await query(
      `UPDATE webhook_events SET status='failed', error=$2 WHERE id=$1`,
      [received.rows[0].id, String(error.message || error).slice(0, 1000)]
    ).catch(() => {});
    return sendError(res, 502, 'VERCEL_SYNC_FAILED', error.message);
  }
});
