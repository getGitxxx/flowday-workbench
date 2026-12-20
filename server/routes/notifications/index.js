import { requireUser } from '../../../lib/auth.js';
import { sendJson, sendError, readJsonBody, asyncHandler } from '../../../lib/http.js';
import { query, withTransaction } from '../../../lib/db.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export default asyncHandler(async function notificationsRoute(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;

  if (req.method === 'GET') {
    const result = await query(
      `SELECT n.*, r.task_id
         FROM notifications n
         LEFT JOIN reminders r ON r.id=n.reminder_id
        WHERE n.user_id=$1
        ORDER BY n.created_at DESC
        LIMIT 100`,
      [user.id]
    );
    const unread = await query(
      `SELECT count(*)::int AS count FROM notifications
        WHERE user_id=$1 AND status IN ('sent','pending','failed')`,
      [user.id]
    );

    return sendJson(res, 200, {
      unread: unread.rows[0].count,
      notifications: result.rows.map((row) => ({
        id: row.id,
        reminderId: row.reminder_id,
        taskId: row.task_id,
        channel: row.channel,
        title: row.title,
        body: row.body,
        status: row.status,
        error: row.error,
        createdAt: row.created_at,
        sentAt: row.sent_at,
        readAt: row.read_at,
        payload: row.payload
      }))
    });
  }

  if (req.method === 'POST') {
    const body = await readJsonBody(req, { limitBytes: 8_000 });
    const action = body.action || 'read';
    const id = String(body.id || '');

    if (!UUID_RE.test(id)) return sendError(res, 400, 'INVALID_ID', '通知 ID 不合法。');

    const notification = await query(
      `SELECT * FROM notifications WHERE id=$1 AND user_id=$2`,
      [id, user.id]
    );
    if (!notification.rowCount) return sendError(res, 404, 'NOTIFICATION_NOT_FOUND', '通知不存在。');
    const row = notification.rows[0];

    if (action === 'read') {
      await query(
        `UPDATE notifications SET status='read', read_at=now() WHERE id=$1 AND user_id=$2`,
        [id, user.id]
      );
      return sendJson(res, 200, { ok: true });
    }

    if (action === 'snooze') {
      const minutes = Math.min(10080, Math.max(1, Number(body.minutes) || 60));
      await withTransaction(async (client) => {
        await client.query(
          `UPDATE notifications SET status='read', read_at=now() WHERE id=$1 AND user_id=$2`,
          [id, user.id]
        );
        if (row.reminder_id) {
          await client.query(
            `UPDATE reminders
                SET status='snoozed', snoozed_until=now()+($3 || ' minutes')::interval
              WHERE id=$1 AND user_id=$2`,
            [row.reminder_id, user.id, String(minutes)]
          );
        }
      });
      return sendJson(res, 200, { ok: true, snoozedMinutes: minutes });
    }

    if (action === 'complete-task') {
      let taskId = body.taskId;
      if (!taskId && row.reminder_id) {
        const reminder = await query(`SELECT task_id FROM reminders WHERE id=$1`, [row.reminder_id]);
        taskId = reminder.rows[0]?.task_id;
      }
      if (taskId) {
        await query(
          `UPDATE tasks
              SET status='done', completed_at=COALESCE(completed_at, now()), client_updated_at=now()
            WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL`,
          [taskId, user.id]
        );
      }
      await query(
        `UPDATE notifications SET status='read', read_at=now() WHERE id=$1 AND user_id=$2`,
        [id, user.id]
      );
      if (row.reminder_id) {
        await query(`UPDATE reminders SET status='sent' WHERE id=$1 AND user_id=$2`, [row.reminder_id, user.id]);
      }
      return sendJson(res, 200, { ok: true, taskId: taskId || null });
    }

    return sendError(res, 400, 'INVALID_ACTION', '不支持的通知操作。');
  }

  res.setHeader('Allow', 'GET, POST');
  return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET、POST 请求。');
});
