import { requireUser } from '../../../lib/auth.js';
import { sendJson, sendError, readJsonBody, asyncHandler } from '../../../lib/http.js';
import { query, withTransaction } from '../../../lib/db.js';
import { validateTaskId } from '../../../lib/validation.js';

export default asyncHandler(async function trashRoute(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;

  if (req.method === 'GET') {
    const result = await query(
      `SELECT id,title,note,status,deleted_at,updated_at
         FROM tasks
        WHERE user_id=$1 AND deleted_at IS NOT NULL
        ORDER BY deleted_at DESC
        LIMIT 200`,
      [user.id]
    );
    return sendJson(res, 200, {
      tasks: result.rows.map((row) => ({
        id: row.id,
        title: row.title,
        note: row.note,
        status: row.status,
        deletedAt: row.deleted_at,
        updatedAt: row.updated_at
      }))
    });
  }

  if (req.method === 'POST') {
    const body = await readJsonBody(req, { limitBytes: 32_000 });
    const action = body.action === 'permanent' ? 'permanent' : 'restore';
    const ids = Array.isArray(body.ids) ? body.ids.slice(0, 100) : [body.id].filter(Boolean);
    const validIds = ids.map((id) => validateTaskId(id));
    if (!validIds.length) return sendError(res, 400, 'IDS_REQUIRED', '请选择回收站任务。');

    if (action === 'restore') {
      const result = await withTransaction(async (client) => {
        const updated = await client.query(
          `UPDATE tasks
              SET deleted_at=NULL,
                  archived=false,
                  client_updated_at = GREATEST(
                    COALESCE(client_updated_at, updated_at, now()), now()
                  ) + interval '1 millisecond'
            WHERE user_id=$1 AND id=ANY($2::text[]) AND deleted_at IS NOT NULL
            RETURNING id,title`,
          [user.id, validIds]
        );
        await client.query(
          `INSERT INTO audit_log (user_id,action,entity_type,metadata)
           VALUES ($1,'trash.restored','task',$2::jsonb)`,
          [user.id, JSON.stringify({ ids: updated.rows.map((r) => r.id) })]
        );
        return updated.rows;
      });
      return sendJson(res, 200, { ok: true, restored: result.length, tasks: result });
    }

    // Permanent deletion intentionally requires one ID at a time.
    if (validIds.length !== 1) {
      return sendError(res, 400, 'ONE_ID_REQUIRED', '永久删除一次只能处理一个任务。');
    }
    const id = validIds[0];

    const owned = await query(
      `SELECT id,title FROM tasks WHERE id=$1 AND user_id=$2 AND deleted_at IS NOT NULL`,
      [id, user.id]
    );
    if (owned.rowCount === 0) return sendError(res, 404, 'NOT_IN_TRASH', '回收站中没有该任务。');

    await withTransaction(async (client) => {
      await client.query(`DELETE FROM tasks WHERE id=$1 AND user_id=$2`, [id, user.id]);
      await client.query(
        `INSERT INTO audit_log (user_id,action,entity_type,entity_id,metadata)
         VALUES ($1,'trash.permanently_deleted','task',$2,$3::jsonb)`,
        [user.id, id, JSON.stringify({ title: owned.rows[0].title, at: new Date().toISOString() })]
      );
    });

    return sendJson(res, 200, { ok: true, deleted: id });
  }

  res.setHeader('Allow', 'GET, POST');
  return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET、POST。');
});
