import { requireUser } from '../../../lib/auth.js';
import { sendJson, sendError, readJsonBody, asyncHandler } from '../../../lib/http.js';
import { query } from '../../../lib/db.js';

export default asyncHandler(async function githubUnlink(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;

  if (req.method !== 'POST' && req.method !== 'DELETE') {
    res.setHeader('Allow', 'POST, DELETE');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 POST 或 DELETE 请求。');
  }

  const body = req.method === 'DELETE' ? {} : await readJsonBody(req, { limitBytes: 16_000 });
  const url = new URL(req.url, 'http://localhost');
  const taskId = String(body.taskId || url.searchParams.get('taskId') || '');
  const externalObjectId = String(body.externalObjectId || url.searchParams.get('externalObjectId') || '');
  const relation = String(body.relation || url.searchParams.get('relation') || '');

  if (!taskId || !externalObjectId) {
    return sendError(res, 400, 'INVALID_LINK', '缺少任务或外部对象 ID。');
  }

  const result = await query(
    `DELETE FROM task_external_links tel
     USING external_objects eo
      WHERE tel.task_id = $1
        AND tel.external_object_id = $2::uuid
        AND eo.id = tel.external_object_id
        AND eo.user_id = $3
        AND eo.provider = 'github'
        AND eo.object_type IN ('issue', 'pull_request')
        AND ($4 = '' OR tel.relation = $4)
     RETURNING tel.relation`,
    [taskId, externalObjectId, user.id, relation]
  );

  if (result.rowCount === 0) return sendError(res, 404, 'LINK_NOT_FOUND', '关联不存在。');

  await query(
    `INSERT INTO audit_log (user_id, action, entity_type, entity_id, metadata)
     VALUES ($1,'github.link_removed','task',$2,$3::jsonb)`,
    [user.id, taskId, JSON.stringify({ externalObjectId, relations: result.rows.map((r) => r.relation) })]
  );

  return sendJson(res, 200, { ok: true });
});
