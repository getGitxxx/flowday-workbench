import crypto from 'node:crypto';
import { query } from './db.js';
import { getDecryptedChannels } from './notification-settings.js';
import { maskWebhookUrl } from './secret-box.js';
import { deliverWebhookMessage } from './notification-channels/webhook.js';
import { deliverFeishuMessage } from './notification-channels/feishu.js';

export function notificationDedupeKey(reminder, occurrenceKey) {
  return `reminder:${reminder.id}:${occurrenceKey}`;
}

// Backwards-compatible export for older scripts/tests.
export async function deliverWebhookNotification(url, payload) {
  return deliverWebhookMessage(url, payload);
}

async function deliverNotification(channel, { destination, secret, title, body, payload }) {
  if (channel === 'feishu') {
    return deliverFeishuMessage(destination, { title, body }, { secret });
  }

  return deliverWebhookMessage(destination, {
    title,
    body,
    ...payload
  });
}

export async function createOrRetryNotification(client, {
  userId,
  reminderId = null,
  channel = 'in_app',
  destination = null,
  secret = null,
  title,
  body = '',
  dedupeKey,
  payload = {}
}) {
  const existing = await client.query(
    `SELECT * FROM notifications WHERE dedupe_key=$1 AND user_id=$2`,
    [dedupeKey, userId]
  );

  let notification = existing.rows[0];

  if (!notification) {
    const inserted = await client.query(
      `INSERT INTO notifications
         (user_id, reminder_id, channel, destination, title, body, status, dedupe_key, payload)
       VALUES ($1,$2,$3,$4,$5,$6,'pending',$7,$8::jsonb)
       ON CONFLICT (dedupe_key) DO NOTHING
       RETURNING *`,
      [
        userId,
        reminderId,
        channel,
        destination ? maskWebhookUrl(destination) : null,
        title,
        body,
        dedupeKey,
        JSON.stringify(payload)
      ]
    );

    if (inserted.rows[0]) {
      notification = inserted.rows[0];
    } else {
      // A concurrent scanner inserted the same dedupe key.
      const concurrent = await client.query(
        `SELECT * FROM notifications WHERE dedupe_key=$1 AND user_id=$2`,
        [dedupeKey, userId]
      );
      notification = concurrent.rows[0];
      if (['sent', 'read'].includes(notification?.status)) {
        return { notification, skipped: true };
      }
    }
  }

  if (['sent', 'read'].includes(notification.status)) {
    return { notification, skipped: true };
  }

  if (channel === 'webhook' || channel === 'feishu') {
    // Prefer the live decrypted destination supplied by settings. The stored row
    // only keeps a masked, non-secret summary for UI/audit display.
    const target = destination;

    if (!target) {
      const failed = await client.query(
        `UPDATE notifications
            SET status='failed', attempts=attempts+1, error=$2
          WHERE id=$1 RETURNING *`,
        [notification.id, '缺少通知渠道地址。']
      );
      return { notification: failed.rows[0], skipped: false, delivered: false };
    }

    try {
      await deliverNotification(channel, {
        destination: target,
        secret,
        title,
        body,
        payload: {
          reminderId,
          notificationId: notification.id,
          ...payload
        }
      });
      const sent = await client.query(
        `UPDATE notifications
            SET status='sent', sent_at=now(), attempts=attempts+1, error=NULL,
                destination=$2
          WHERE id=$1 RETURNING *`,
        [notification.id, maskWebhookUrl(target)]
      );
      return { notification: sent.rows[0], skipped: false, delivered: true };
    } catch (error) {
      const failed = await client.query(
        `UPDATE notifications
            SET status='failed', attempts=attempts+1, error=$2, destination=$3
          WHERE id=$1 RETURNING *`,
        [
          notification.id,
          String(error.message || error).slice(0, 1000),
          maskWebhookUrl(target)
        ]
      );
      return { notification: failed.rows[0], skipped: false, delivered: false };
    }
  }

  const sent = await client.query(
    `UPDATE notifications
        SET status='sent', sent_at=COALESCE(sent_at, now()), attempts=attempts+1, error=NULL
      WHERE id=$1 RETURNING *`,
    [notification.id]
  );
  return { notification: sent.rows[0], skipped: false, delivered: true };
}

/**
 * Create the in-app notification plus one notification row per configured
 * external channel subscribed to eventType. Each channel gets a unique dedupe
 * suffix so Cron retries remain idempotent per destination.
 */
export async function dispatchEventNotifications(client, {
  userId,
  eventType,
  title,
  body = '',
  dedupeKey,
  payload = {},
  reminderId = null,
  includeInApp = true
}) {
  const results = [];

  if (includeInApp) {
    results.push(await createOrRetryNotification(client, {
      userId,
      reminderId,
      channel: 'in_app',
      title,
      body,
      dedupeKey,
      payload: { ...payload, eventType }
    }));
  }

  const channels = await getDecryptedChannels(userId, eventType);
  for (const channel of channels) {
    results.push(await createOrRetryNotification(client, {
      userId,
      reminderId,
      channel: channel.type,
      destination: channel.destination,
      secret: channel.secret,
      title,
      body,
      dedupeKey: `${dedupeKey}:${channel.id}`,
      payload: {
        ...payload,
        eventType,
        channelId: channel.id,
        channelName: channel.name
      }
    }));
  }

  const failed = results.filter((result) => !result.delivered && !result.skipped).length;
  const delivered = results.filter((result) => result.delivered).length;
  const skipped = results.filter((result) => result.skipped).length;

  return { results, total: results.length, failed, delivered, skipped };
}

export function hashCalendarToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function generateCalendarToken() {
  return `fdtcal_${crypto.randomBytes(24).toString('hex')}`;
}
