import { requireCronSecret } from '../../../lib/auth.js';
import { sendJson, sendError, asyncHandler } from '../../../lib/http.js';
import { query, withTransaction } from '../../../lib/db.js';
import { getOwnerUserId } from '../../../lib/github.js';
import { createOrRetryNotification, notificationDedupeKey } from '../../../lib/notifications.js';
import { processRecurringTasks } from '../../../lib/recurring.js';

export default asyncHandler(async function cronReminders(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET 或 POST 请求。');
  }

  if (!requireCronSecret(req)) {
    return sendError(res, 401, 'UNAUTHORIZED_CRON', '无效或缺失的 Cron Secret。');
  }

  const due = await withTransaction(async (client) => {
    const result = await client.query(
      `SELECT * FROM reminders
        WHERE status IN ('pending','snoozed')
          AND COALESCE(snoozed_until, remind_at) <= now()
        ORDER BY COALESCE(snoozed_until, remind_at)
        LIMIT 100
        FOR UPDATE SKIP LOCKED`
    );
    return result.rows;
  });

  let sent = 0;
  let failed = 0;
  const details = [];

  for (const reminder of due) {
    try {
      const occurrenceKey = (reminder.snoozed_until || reminder.remind_at).toISOString();
      const dedupeKey = notificationDedupeKey(reminder, occurrenceKey);
      const payload = reminder.payload || {};

      const title = payload.title
        || (reminder.kind === 'due' ? '任务到期提醒' : 'Flowday 提醒');
      const body = payload.note
        || (reminder.task_id ? '你有一个任务需要处理。' : '这是一条 Flowday 提醒。');

      const result = await withTransaction(async (client) =>
        createOrRetryNotification(client, {
          userId: reminder.user_id,
          reminderId: reminder.id,
          channel: reminder.channel,
          destination: payload.destination || null,
          title,
          body,
          dedupeKey,
          payload: { ...payload, kind: reminder.kind, taskId: reminder.task_id }
        })
      );

      if (result.delivered || result.skipped) {
        await query(
          `UPDATE reminders
              SET status='sent',
                  remind_at=COALESCE(snoozed_until, remind_at),
                  snoozed_until=NULL
            WHERE id=$1`,
          [reminder.id]
        );
        sent += 1;
      } else {
        failed += 1;
      }

      details.push({
        reminderId: reminder.id,
        notificationId: result.notification.id,
        status: result.notification.status,
        attempts: result.notification.attempts
      });
    } catch (error) {
      failed += 1;
      details.push({ reminderId: reminder.id, error: error.message });
    }
  }

  let recurring = null;
  try {
    const ownerId = await getOwnerUserId().catch(() => null);
    recurring = await processRecurringTasks(ownerId);
  } catch (error) {
    recurring = { error: error.message };
  }

  return sendJson(res, failed ? 207 : 200, {
    ok: failed === 0,
    due: due.length,
    sent,
    failed,
    details,
    recurring
  });
});
