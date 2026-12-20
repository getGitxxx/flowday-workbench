import { requireUser } from '../../../lib/auth.js';
import { sendJson, sendError, readJsonBody, asyncHandler } from '../../../lib/http.js';
import { query } from '../../../lib/db.js';

const KINDS = new Set(['due', 'daily_plan', 'recurring', 'custom']);
const CHANNELS = new Set(['in_app', 'webhook']);

export default asyncHandler(async function remindersCollection(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;

  if (req.method === 'GET') {
    const result = await query(
      `SELECT r.*, t.title AS task_title
         FROM reminders r
         LEFT JOIN tasks t ON t.id=r.task_id
        WHERE r.user_id=$1
        ORDER BY COALESCE(r.snoozed_until, r.remind_at) ASC
        LIMIT 200`,
      [user.id]
    );
    return sendJson(res, 200, {
      reminders: result.rows.map((row) => ({
        id: row.id,
        taskId: row.task_id,
        taskTitle: row.task_title,
        kind: row.kind,
        remindAt: row.remind_at,
        status: row.status,
        snoozedUntil: row.snoozed_until,
        channel: row.channel,
        payload: row.payload,
        createdAt: row.created_at
      }))
    });
  }

  if (req.method === 'POST') {
    const body = await readJsonBody(req, { limitBytes: 12_000 });
    const kind = KINDS.has(body.kind) ? body.kind : 'custom';
    const channel = CHANNELS.has(body.channel) ? body.channel : 'in_app';
    const remindAt = new Date(body.remindAt || Date.now() + 60 * 60 * 1000);
    const taskId = body.taskId ? String(body.taskId) : null;
    const destination = channel === 'webhook' ? String(body.destination || '').slice(0, 1000) : null;

    if (Number.isNaN(remindAt.getTime())) {
      return sendError(res, 400, 'INVALID_TIME', '提醒时间不合法。');
    }

    if (taskId) {
      const owned = await query(`SELECT id FROM tasks WHERE id=$1 AND user_id=$2`, [taskId, user.id]);
      if (owned.rowCount === 0) return sendError(res, 404, 'TASK_NOT_FOUND', '任务不存在。');
    }

    if (channel === 'webhook' && !destination && !process.env.NOTIFICATION_WEBHOOK_URL) {
      return sendError(res, 400, 'WEBHOOK_REQUIRED', '请填写 Webhook 地址或配置 NOTIFICATION_WEBHOOK_URL。');
    }

    const payload = {
      note: String(body.note || '').slice(0, 1000),
      title: String(body.title || '').slice(0, 200),
      destination
    };

    const result = await query(
      `INSERT INTO reminders (user_id, task_id, kind, remind_at, channel, payload)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb)
       RETURNING *`,
      [user.id, taskId, kind, remindAt, channel, JSON.stringify(payload)]
    );

    return sendJson(res, 201, { reminder: result.rows[0] });
  }

  res.setHeader('Allow', 'GET, POST');
  return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET、POST 请求。');
});
