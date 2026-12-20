import { requireUser } from '../../../lib/auth.js';
import { sendJson, sendError, readJsonBody, asyncHandler } from '../../../lib/http.js';
import { query, withTransaction } from '../../../lib/db.js';
import { ENTRY_SELECT, normalizeEntryRow, recalcTaskTime } from '../../../lib/time-entries.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export default asyncHandler(async function timer(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 POST 请求。');
  }

  const body = await readJsonBody(req, { limitBytes: 8_000 });
  const action = body.action === 'stop' ? 'stop' : 'start';

  if (action === 'start') {
    const taskId = String(body.taskId || '');
    if (!taskId) return sendError(res, 400, 'TASK_ID_REQUIRED', '请选择任务。');

    const result = await withTransaction(async (client) => {
      const task = await client.query(
        `SELECT id FROM tasks WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL`,
        [taskId, user.id]
      );
      if (task.rowCount === 0) {
        const error = new Error('任务不存在。');
        error.statusCode = 404;
        error.code = 'TASK_NOT_FOUND';
        throw error;
      }

      // 同一用户只保留一个运行中的计时器；开始新任务时自动结算旧计时。
      const active = await client.query(
        `SELECT id, task_id, started_at FROM time_entries
          WHERE user_id=$1 AND ended_at IS NULL
          ORDER BY started_at DESC FOR UPDATE`,
        [user.id]
      );

      for (const row of active.rows) {
        const minutes = Math.max(1, Math.round((Date.now() - new Date(row.started_at).getTime()) / 60_000));
        await client.query(
          `UPDATE time_entries
              SET ended_at=now(), duration_minutes=$2
            WHERE id=$1`,
          [row.id, minutes]
        );
        await recalcTaskTime(client, row.task_id);
      }

      const inserted = await client.query(
        `INSERT INTO time_entries (task_id, user_id, started_at, note, source)
         VALUES ($1,$2,now(),$3,'timer')
         RETURNING id`,
        [taskId, user.id, String(body.note || '').slice(0, 1000)]
      );
      return inserted.rows[0].id;
    });

    const row = await query(`${ENTRY_SELECT} WHERE te.id=$1`, [result]);
    return sendJson(res, 201, { entry: normalizeEntryRow(row.rows[0]) });
  }

  const id = String(body.id || '');
  if (!UUID_RE.test(id)) return sendError(res, 400, 'INVALID_ID', '计时记录 ID 不合法。');

  const stopped = await withTransaction(async (client) => {
    const active = await client.query(
      `SELECT id, task_id, started_at FROM time_entries
        WHERE id=$1 AND user_id=$2 AND ended_at IS NULL
        FOR UPDATE`,
      [id, user.id]
    );
    if (active.rowCount === 0) {
      const error = new Error('没有找到运行中的计时。');
      error.statusCode = 404;
      error.code = 'TIMER_NOT_RUNNING';
      throw error;
    }

    const row = active.rows[0];
    const minutes = Math.max(1, Math.round((Date.now() - new Date(row.started_at).getTime()) / 60_000));
    await client.query(
      `UPDATE time_entries
          SET ended_at=now(), duration_minutes=$3
        WHERE id=$1 AND user_id=$2`,
      [id, user.id, minutes]
    );
    await recalcTaskTime(client, row.task_id);
    return row.task_id;
  });

  const row = await query(`${ENTRY_SELECT} WHERE te.id=$1`, [id]);
  return sendJson(res, 200, { entry: normalizeEntryRow(row.rows[0]), taskId: stopped });
});
