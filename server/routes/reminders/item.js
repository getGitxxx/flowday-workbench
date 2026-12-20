import { requireUser } from '../../../lib/auth.js';
import { sendJson, sendError, readJsonBody, asyncHandler } from '../../../lib/http.js';
import { query } from '../../../lib/db.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export default asyncHandler(async function reminderItem(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;

  const url = new URL(req.url, 'http://localhost');
  const id = String(req.query?.id || url.searchParams.get('id') || '');
  if (!UUID_RE.test(id)) return sendError(res, 400, 'INVALID_ID', '提醒 ID 不合法。');

  if (req.method === 'PATCH' || req.method === 'POST') {
    const body = await readJsonBody(req, { limitBytes: 8_000 });
    const action = body.action || 'cancel';

    if (action === 'snooze') {
      const minutes = Math.min(10080, Math.max(1, Number(body.minutes) || 60));
      const result = await query(
        `UPDATE reminders
            SET status='snoozed',
                snoozed_until = now() + ($3 || ' minutes')::interval
          WHERE id=$1 AND user_id=$2
          RETURNING *`,
        [id, user.id, String(minutes)]
      );
      if (!result.rowCount) return sendError(res, 404, 'REMINDER_NOT_FOUND', '提醒不存在。');
      return sendJson(res, 200, { reminder: result.rows[0] });
    }

    if (action === 'cancel') {
      const result = await query(
        `UPDATE reminders SET status='cancelled', snoozed_until=NULL
          WHERE id=$1 AND user_id=$2 RETURNING *`,
        [id, user.id]
      );
      if (!result.rowCount) return sendError(res, 404, 'REMINDER_NOT_FOUND', '提醒不存在。');
      return sendJson(res, 200, { reminder: result.rows[0] });
    }

    if (action === 'update') {
      const remindAt = body.remindAt ? new Date(body.remindAt) : null;
      if (remindAt && Number.isNaN(remindAt.getTime())) {
        return sendError(res, 400, 'INVALID_TIME', '提醒时间不合法。');
      }
      const result = await query(
        `UPDATE reminders
            SET remind_at=COALESCE($3, remind_at),
                status=CASE WHEN $3 IS NOT NULL THEN 'pending' ELSE status END,
                snoozed_until=CASE WHEN $3 IS NOT NULL THEN NULL ELSE snoozed_until END
          WHERE id=$1 AND user_id=$2 RETURNING *`,
        [id, user.id, remindAt]
      );
      if (!result.rowCount) return sendError(res, 404, 'REMINDER_NOT_FOUND', '提醒不存在。');
      return sendJson(res, 200, { reminder: result.rows[0] });
    }

    return sendError(res, 400, 'INVALID_ACTION', '不支持的提醒操作。');
  }

  if (req.method === 'DELETE') {
    const result = await query(
      `UPDATE reminders SET status='cancelled' WHERE id=$1 AND user_id=$2 RETURNING id`,
      [id, user.id]
    );
    if (!result.rowCount) return sendError(res, 404, 'REMINDER_NOT_FOUND', '提醒不存在。');
    return sendJson(res, 200, { ok: true });
  }

  res.setHeader('Allow', 'PATCH, POST, DELETE');
  return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 PATCH、POST、DELETE 请求。');
});
