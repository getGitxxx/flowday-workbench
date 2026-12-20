import { requireUser } from '../../../lib/auth.js';
import { sendJson, sendError, readJsonBody, asyncHandler } from '../../../lib/http.js';
import { query } from '../../../lib/db.js';
import { processRecurringTasks } from '../../../lib/recurring.js';

export default asyncHandler(async function recurringRoute(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;

  if (req.method === 'GET') {
    const result = await query(
      `SELECT id,title,status,due_date,recurrence_rule,completed_at
         FROM tasks
        WHERE user_id=$1
          AND deleted_at IS NULL
          AND recurrence_rule IS NOT NULL
        ORDER BY (recurrence_rule->>'active') DESC, due_date ASC NULLS LAST
        LIMIT 200`,
      [user.id]
    );
    return sendJson(res, 200, { tasks: result.rows });
  }

  if (req.method === 'POST') {
    const body = await readJsonBody(req, { limitBytes: 8_000 });

    if (body.action === 'process') {
      const result = await processRecurringTasks(user.id);
      return sendJson(res, 200, result);
    }

    const taskId = String(body.taskId || '');
    const frequency = body.frequency === 'weekly' ? 'weekly' : body.frequency === 'daily' ? 'daily' : null;
    if (!taskId) return sendError(res, 400, 'TASK_ID_REQUIRED', '请选择任务。');
    if (!frequency) return sendError(res, 400, 'INVALID_FREQUENCY', '周期仅支持 daily 或 weekly。');

    const interval = Math.min(52, Math.max(1, Number.parseInt(body.interval, 10) || 1));
    const active = body.active !== false;
    const rule = JSON.stringify({ frequency, interval, active });

    const result = await query(
      `UPDATE tasks
          SET recurrence_rule=$3::jsonb, client_updated_at=now()
        WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL
        RETURNING id, recurrence_rule`,
      [taskId, user.id, rule]
    );
    if (!result.rowCount) return sendError(res, 404, 'TASK_NOT_FOUND', '任务不存在。');

    return sendJson(res, 200, { task: result.rows[0] });
  }

  res.setHeader('Allow', 'GET, POST');
  return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET、POST 请求。');
});
