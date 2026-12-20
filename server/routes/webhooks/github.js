import crypto from 'node:crypto';
import { query, withTransaction } from '../../../lib/db.js';
import { asyncHandler, readRawBody, sendError, sendJson } from '../../../lib/http.js';
import { githubSignatureIsValid, stableDeliveryId } from '../../../lib/webhook-security.js';
import { getOwnerUserId, normalizeGitHubObject, upsertExternalObject } from '../../../lib/github.js';
import { upsertInboxEvent } from '../../../lib/inbox.js';

const SUPPORTED_EVENTS = new Set(['ping', 'issues', 'pull_request']);

function eventObject(eventType, payload) {
  if (eventType === 'issues' && payload.issue) {
    return normalizeGitHubObject(payload.issue, payload.repository?.full_name, 'issue');
  }
  if (eventType === 'pull_request' && payload.pull_request) {
    return normalizeGitHubObject(payload.pull_request, payload.repository?.full_name, 'pull_request');
  }
  return null;
}

export default asyncHandler(async function githubWebhook(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 POST 请求。');
  }

  const secret = process.env.GITHUB_WEBHOOK_SECRET;
  const rawBody = await readRawBody(req, { limitBytes: 2_000_000 });
  const signature = req.headers['x-hub-signature-256'];
  const deliveryId = stableDeliveryId('github', rawBody, req.headers['x-github-delivery']);
  const eventType = String(req.headers['x-github-event'] || 'unknown').slice(0, 100);

  if (!secret) {
    return sendError(res, 503, 'WEBHOOK_NOT_CONFIGURED', '尚未配置 GITHUB_WEBHOOK_SECRET。');
  }

  if (!githubSignatureIsValid(rawBody, signature, secret)) {
    const bodyHash = crypto.createHash('sha256').update(rawBody).digest('hex');
    const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
    const ipHash = crypto.createHash('sha256').update(`${process.env.APP_SECRET || 'flowday'}:${ip}`).digest('hex').slice(0, 24);
    await query(
      `INSERT INTO webhook_events (provider, delivery_id, event_type, signature_valid, status, headers, payload, error)
       VALUES ('github', $1, $2, false, 'failed', $3::jsonb, $4::jsonb, 'invalid_signature')
       ON CONFLICT (provider, delivery_id) DO NOTHING`,
      [
        deliveryId,
        eventType,
        JSON.stringify({ ipHash, userAgent: String(req.headers['user-agent'] || '').slice(0, 160) }),
        JSON.stringify({ bytes: rawBody.length, bodySha256: bodyHash, preview: rawBody.slice(0, 200).toString('utf8') })
      ]
    ).catch(() => {});

    return sendError(res, 401, 'INVALID_SIGNATURE', 'GitHub Webhook 签名无效。');
  }

  let payload;
  try {
    payload = JSON.parse(rawBody.toString('utf8'));
  } catch {
    return sendError(res, 400, 'INVALID_JSON', 'Webhook body 不是合法 JSON。');
  }

  const received = await query(
    `INSERT INTO webhook_events (provider, delivery_id, event_type, signature_valid, status, headers, payload)
     VALUES ('github', $1, $2, true, 'received', $3::jsonb, $4::jsonb)
     ON CONFLICT (provider, delivery_id) DO NOTHING
     RETURNING id`,
    [
      deliveryId,
      eventType,
      JSON.stringify({
        action: payload.action || null,
        delivery: req.headers['x-github-delivery'] || null,
        hookInstallationTargetType: req.headers['x-github-hook-installation-target-type'] || null
      }),
      JSON.stringify(payload)
    ]
  );

  if (received.rowCount === 0) {
    return sendJson(res, 200, { ok: true, duplicate: true, deliveryId });
  }

  const webhookEventId = received.rows[0].id;

  try {
    const userId = await getOwnerUserId();
    if (!userId) throw new Error('No Flowday user available for GitHub webhook.');

    if (eventType === 'ping') {
      await query(
        `UPDATE webhook_events SET status='processed', processed_at=now(), error=NULL WHERE id=$1`,
        [webhookEventId]
      );
      return sendJson(res, 200, { ok: true, pong: true, deliveryId });
    }

    if (!SUPPORTED_EVENTS.has(eventType)) {
      await query(
        `UPDATE webhook_events SET status='ignored', processed_at=now() WHERE id=$1`,
        [webhookEventId]
      );
      return sendJson(res, 200, { ok: true, ignored: eventType, deliveryId });
    }

    const object = eventObject(eventType, payload);
    if (!object) {
      await query(
        `UPDATE webhook_events SET status='ignored', processed_at=now(), error='missing_object' WHERE id=$1`,
        [webhookEventId]
      );
      return sendJson(res, 200, { ok: true, ignored: 'missing_object', deliveryId });
    }

    await withTransaction(async (client) => {
      const external = await upsertExternalObject(userId, object, client);

      await client.query(
        `INSERT INTO task_events (task_id, user_id, event_type, payload)
         SELECT tel.task_id, $2, 'external_update', $3::jsonb
           FROM task_external_links tel
          WHERE tel.external_object_id = $1`,
        [
          external.id,
          userId,
          JSON.stringify({
            provider: 'github',
            event: eventType,
            action: payload.action || null,
            number: object.number,
            title: object.title,
            state: object.state,
            url: object.url
          })
        ]
      );

      const severity = object.state === 'merged' || (eventType === 'pull_request' && payload.action === 'opened')
        ? 'success'
        : object.state === 'closed'
          ? 'warning'
          : 'info';

      await upsertInboxEvent(client, userId, {
        source: 'github',
        eventType: `${eventType}.${payload.action || 'update'}`,
        severity,
        title: `${object.objectType === 'pull_request' ? 'PR' : 'Issue'} #${object.number} · ${object.title}`,
        summary: `${object.repoFullName || ''} 当前状态：${object.state}`,
        url: object.url,
        repoFullName: object.repoFullName,
        externalObjectId: external.id,
        fingerprint: `github:${object.objectType}:${object.repoFullName}:${object.number}`,
        payload: {
          action: payload.action || null,
          number: object.number,
          state: object.state,
          sender: payload.sender?.login || null
        }
      });
    });

    await query(
      `UPDATE webhook_events SET status='processed', processed_at=now(), error=NULL WHERE id=$1`,
      [webhookEventId]
    );

    return sendJson(res, 200, { ok: true, deliveryId, object: { number: object.number, state: object.state } });
  } catch (error) {
    await query(
      `UPDATE webhook_events SET status='failed', error=$2 WHERE id=$1`,
      [webhookEventId, String(error.message || error).slice(0, 1000)]
    ).catch(() => {});
    throw error;
  }
});
