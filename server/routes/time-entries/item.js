import { requireUser } from '../../../lib/auth.js';
import { sendJson, sendError, readJsonBody, asyncHandler } from '../../../lib/http.js';
import { query, withTransaction } from '../../../lib/db.js';
import { ENTRY_SELECT, normalizeEntryRow, recalcTaskTime } from '../../../lib/time-entries.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export default asyncHandler(async function timeEntryItem(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;

  const url = new URL(req.url, 'http://localhost');
  const id = String(req.query?.id || url.searchParams.get('id') || '');
  if (!UUID_RE.test(id)) return sendError(res, 400, 'INVALID_ID', '记录 ID 不合法。');

  const existing = await query(
    `SELECT * FROM time_entries WHERE id=$1 AND user_id=$2`,
    [id, user.id]
  );
  if (existing.rowCount === 0) return sendError(res, 404, 'ENTRY_NOT_FOUND', '工时记录不存在。');
  const before = existing.rows[0];

  if (req.method === 'PATCH' || req.method === 'POST') {
    const body = await readJsonBody(req, { limitBytes: 8_000 });
    const durationMinutes = body.durationMinutes === undefined
      ? Number(before.duration_minutes)
      : Math.round(Number(body.durationMinutes));
    const note = body.note === undefined ? before.note : String(body.note).slice(0, 1000);
    const taskId = body.taskId ? String(body.taskId) : before.task_id;

    if (!Number.isFinite(durationMinutes) || durationMinutes < 1 || durationMinutes > 1440) {
      return sendError(res, 400, 'INVALID_DURATION', '工时需为 1–1440 分钟。');
    }

    const entry = await withTransaction(async (client) => {
      const owned = await client.query(
        `SELECT id FROM tasks WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL`,
        [taskId, user.id]
      );
      if (owned.rowCount === 0) {
        const error = new Error('任务不存在。');
        error.statusCode = 404;
        error.code = 'TASK_NOT_FOUND';
        throw error;
      }

      const startedAt = before.started_at;
      const endedAt = before.ended_at
        ? new Date(new Date(startedAt).getTime() + durationMinutes * 60_000)
        : null;

      const updated = await client.query(
        `UPDATE time_entries
            SET task_id=$3, duration_minutes=$4, note=$5, ended_at=$6
          WHERE id=$1 AND user_id=$2
          RETURNING *`,
        [id, user.id, taskId, durationMinutes, note, endedAt]
      );

      await recalcTaskTime(client, before.task_id);
      if (taskId !== before.task_id) await recalcTaskTime(client, taskId);
      return updated.rows[0];
    });

    const row = await query(`${ENTRY_SELECT} WHERE te.id=$1`, [entry.id]);
    return sendJson(res, 200, { entry: normalizeEntryRow(row.rows[0]) });
  }

  if (req.method === 'DELETE') {
    await withTransaction(async (client) => {
      await client.query(`DELETE FROM time_entries WHERE id=$1 AND user_id=$2`, [id, user.id]);
      await recalcTaskTime(client, before.task_id);
    });
    return sendJson(res, 200, { ok: true });
  }

  res.setHeader('Allow', 'PATCH, POST, DELETE');
  return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 PATCH、POST、DELETE 请求。');
});
