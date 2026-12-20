import crypto from 'node:crypto';
import { query } from './db.js';

export function notificationDedupeKey(reminder, occurrenceKey) {
  return `reminder:${reminder.id}:${occurrenceKey}`;
}

export async function deliverWebhookNotification(url, payload) {
  const target = new URL(url);
  if (!['http:', 'https:'].includes(target.protocol)) {
    throw new Error('Webhook 地址必须使用 http 或 https。');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(target, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-flowday-event': 'notification'
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });

    if (!response.ok) {
      throw new Error(`Webhook 返回 ${response.status}`);
    }
    return { statusCode: response.status };
  } finally {
    clearTimeout(timer);
  }
}

export async function createOrRetryNotification(client, {
  userId,
  reminderId,
  channel = 'in_app',
  destination = null,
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
      [userId, reminderId, channel, destination, title, body, dedupeKey, JSON.stringify(payload)]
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

  if (channel === 'webhook') {
    const target = destination
      || notification.destination
      || process.env.NOTIFICATION_WEBHOOK_URL
      || process.env.GENERIC_WEBHOOK_URL;

    if (!target) {
      const failed = await client.query(
        `UPDATE notifications
            SET status='failed', attempts=attempts+1, error=$2
          WHERE id=$1 RETURNING *`,
        [notification.id, '缺少 Webhook 地址。']
      );
      return { notification: failed.rows[0], skipped: false, delivered: false };
    }

    try {
      await deliverWebhookNotification(target, {
        title,
        body,
        reminderId,
        notificationId: notification.id,
        ...payload
      });
      const sent = await client.query(
        `UPDATE notifications
            SET status='sent', sent_at=now(), attempts=attempts+1, error=NULL, destination=$2
          WHERE id=$1 RETURNING *`,
        [notification.id, target]
      );
      return { notification: sent.rows[0], skipped: false, delivered: true };
    } catch (error) {
      const failed = await client.query(
        `UPDATE notifications
            SET status='failed', attempts=attempts+1, error=$2, destination=$3
          WHERE id=$1 RETURNING *`,
        [notification.id, String(error.message || error).slice(0, 1000), target]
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

export function hashCalendarToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function generateCalendarToken() {
  return `fdtcal_${crypto.randomBytes(24).toString('hex')}`;
}
