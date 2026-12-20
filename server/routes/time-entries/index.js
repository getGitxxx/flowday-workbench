import { requireUser } from '../../../lib/auth.js';
import { sendJson, sendError, readJsonBody, asyncHandler } from '../../../lib/http.js';
import { query, withTransaction } from '../../../lib/db.js';
import { dayBounds, parseDateParam } from '../../../lib/day.js';
import { ENTRY_SELECT, normalizeEntryRow, recalcTaskTime } from '../../../lib/time-entries.js';

async function ownedTask(client, taskId, userId) {
  const result = await client.query(
    `SELECT id FROM tasks WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL`,
    [taskId, userId]
  );
  return result.rowCount > 0;
}

export default asyncHandler(async function timeEntriesCollection(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;

  if (req.method === 'GET') {
    const url = new URL(req.url, 'http://localhost');
    const date = parseDateParam(url.searchParams.get('date'));
    const { start, end } = dayBounds(date);

    const result = await query(
      `${ENTRY_SELECT}
        WHERE te.user_id=$1
          AND te.started_at >= $2
          AND te.started_at < $3
        ORDER BY te.started_at DESC`,
      [user.id, start, end]
    );

    const active = await query(
      `${ENTRY_SELECT}
        WHERE te.user_id=$1 AND te.ended_at IS NULL
        ORDER BY te.started_at DESC LIMIT 1`,
      [user.id]
    );

    const total = result.rows.reduce((sum, row) => sum + Number(row.duration_minutes || 0), 0);
    return sendJson(res, 200, {
      date,
      entries: result.rows.map(normalizeEntryRow),
      active: active.rows[0] ? normalizeEntryRow(active.rows[0]) : null,
      totalMinutes: total
    });
  }

  if (req.method === 'POST') {
    const body = await readJsonBody(req, { limitBytes: 16_000 });
    const taskId = String(body.taskId || '');
    const durationMinutes = Math.round(Number(body.durationMinutes));
    const note = String(body.note || '').slice(0, 1000);
    let startedAt = body.startedAt ? new Date(body.startedAt) : null;

    if (!taskId) return sendError(res, 400, 'TASK_ID_REQUIRED', '请选择任务。');
    if (!Number.isFinite(durationMinutes) || durationMinutes < 1 || durationMinutes > 1440) {
      return sendError(res, 400, 'INVALID_DURATION', '工时需为 1–1440 分钟。');
    }
    if (!startedAt || Number.isNaN(startedAt.getTime())) {
      startedAt = new Date(Date.now() - durationMinutes * 60_000);
    }

    const endedAt = new Date(startedAt.getTime() + durationMinutes * 60_000);

    const entry = await withTransaction(async (client) => {
      if (!(await ownedTask(client, taskId, user.id))) {
        const error = new Error('任务不存在。');
        error.statusCode = 404;
        error.code = 'TASK_NOT_FOUND';
        throw error;
      }

      const inserted = await client.query(
        `INSERT INTO time_entries
           (task_id, user_id, started_at, ended_at, duration_minutes, note, source)
         VALUES ($1,$2,$3,$4,$5,$6,'manual')
         RETURNING *`,
        [taskId, user.id, startedAt, endedAt, durationMinutes, note]
      );
      await recalcTaskTime(client, taskId);
      return inserted.rows[0];
    });

    const row = await query(`${ENTRY_SELECT} WHERE te.id=$1`, [entry.id]);
    return sendJson(res, 201, { entry: normalizeEntryRow(row.rows[0]) });
  }

  res.setHeader('Allow', 'GET, POST');
  return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET、POST 请求。');
});
