import { requireUser } from '../../lib/auth.js';
import { sendJson, sendError, readJsonBody, asyncHandler } from '../../lib/http.js';
import { query } from '../../lib/db.js';
import { parseDateParam } from '../../lib/day.js';

function normalizePlan(row, date) {
  return {
    date,
    focusTaskIds: Array.isArray(row?.focus_task_ids) ? row.focus_task_ids : [],
    blocked: row?.blocked || '',
    tomorrow: row?.tomorrow || '',
    notes: row?.notes || '',
    updatedAt: row?.updated_at || null
  };
}

export default asyncHandler(async function dailyPlanRoute(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;

  const url = new URL(req.url, 'http://localhost');
  const date = parseDateParam(url.searchParams.get('date'));

  if (req.method === 'GET') {
    const result = await query(
      `SELECT * FROM daily_plans WHERE user_id=$1 AND plan_date=$2::date`,
      [user.id, date]
    );
    return sendJson(res, 200, { plan: normalizePlan(result.rows[0], date) });
  }

  if (req.method === 'PUT' || req.method === 'POST') {
    const body = await readJsonBody(req, { limitBytes: 24_000 });
    const planDate = parseDateParam(body.date || date);
    const focusTaskIds = Array.isArray(body.focusTaskIds)
      ? [...new Set(body.focusTaskIds.filter((id) => typeof id === 'string'))]
      : [];
    if (focusTaskIds.length > 5) {
      return sendError(res, 400, 'TOO_MANY_FOCUS_TASKS', '每日重点最多选择 5 个任务。');
    }
    const blocked = String(body.blocked || '').slice(0, 5000);
    const tomorrow = String(body.tomorrow || '').slice(0, 10_000);
    const notes = String(body.notes || '').slice(0, 10_000);

    if (focusTaskIds.length) {
      const owned = await query(
        `SELECT id FROM tasks
          WHERE user_id=$1 AND deleted_at IS NULL AND id = ANY($2::text[])`,
        [user.id, focusTaskIds]
      );
      if (owned.rowCount !== focusTaskIds.length) {
        return sendError(res, 400, 'INVALID_TASK_ID', '重点任务中包含不可用的任务。');
      }
    }

    const result = await query(
      `INSERT INTO daily_plans (user_id, plan_date, focus_task_ids, blocked, tomorrow, notes)
       VALUES ($1,$2::date,$3::jsonb,$4,$5,$6)
       ON CONFLICT (user_id, plan_date) DO UPDATE SET
         focus_task_ids=EXCLUDED.focus_task_ids,
         blocked=EXCLUDED.blocked,
         tomorrow=EXCLUDED.tomorrow,
         notes=EXCLUDED.notes
       RETURNING *`,
      [user.id, planDate, JSON.stringify(focusTaskIds), blocked, tomorrow, notes]
    );

    return sendJson(res, 200, { plan: normalizePlan(result.rows[0], planDate) });
  }

  res.setHeader('Allow', 'GET, PUT, POST');
  return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET、PUT、POST 请求。');
});
