import { requireUser } from '../../../lib/auth.js';
import { sendJson, sendError, readJsonBody, asyncHandler } from '../../../lib/http.js';
import { query } from '../../../lib/db.js';
import {
  GitHubApiError,
  externalObjectToApi,
  resolveGitHubObject,
  upsertExternalObject
} from '../../../lib/github.js';

const RELATIONS = new Set(['related', 'issue', 'pull_request', 'deployment', 'alert']);

async function taskOwnedByUser(taskId, userId) {
  const result = await query(
    `SELECT id FROM tasks
      WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`,
    [String(taskId || ''), userId]
  );
  return result.rowCount > 0;
}

async function listLinks(taskId, userId) {
  const result = await query(
    `SELECT eo.*, tel.relation, tel.created_at AS linked_at
       FROM task_external_links tel
       JOIN external_objects eo ON eo.id = tel.external_object_id
      WHERE tel.task_id = $1
        AND eo.user_id = $2
        AND eo.provider = 'github'
        AND eo.object_type IN ('issue', 'pull_request')
      ORDER BY tel.created_at DESC`,
    [taskId, userId]
  );
  return result.rows.map((row) => externalObjectToApi(row, row.relation, row.linked_at));
}

export default asyncHandler(async function githubLinks(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;

  const taskId = String(
    req.query?.taskId || new URL(req.url, 'http://localhost').searchParams.get('taskId') || ''
  );

  if (req.method === 'GET') {
    if (!taskId) return sendError(res, 400, 'TASK_ID_REQUIRED', '缺少任务 ID。');
    if (!(await taskOwnedByUser(taskId, user.id))) {
      return sendError(res, 404, 'TASK_NOT_FOUND', '任务不存在。');
    }
    const links = await listLinks(taskId, user.id);
    return sendJson(res, 200, { links });
  }

  if (req.method === 'POST') {
    const body = await readJsonBody(req, { limitBytes: 32_000 });
    const targetTaskId = String(body.taskId || taskId || '');
    if (!targetTaskId) return sendError(res, 400, 'TASK_ID_REQUIRED', '缺少任务 ID。');
    if (!(await taskOwnedByUser(targetTaskId, user.id))) {
      return sendError(res, 404, 'TASK_NOT_FOUND', '任务不存在。');
    }

    const input = String(body.input || body.url || '').trim();
    const repo = String(body.repo || '').trim();
    if (!input && !body.object) {
      return sendError(res, 400, 'REFERENCE_REQUIRED', '请提供 GitHub 链接、编号或搜索结果。');
    }

    let object;
    try {
      object = body.object?.externalId
        ? body.object
        : await resolveGitHubObject(input, repo);
    } catch (error) {
      if (error instanceof GitHubApiError) {
        return sendError(res, error.status, error.code, error.message);
      }
      throw error;
    }

    if (!object?.externalId) {
      return sendError(res, 404, 'GITHUB_OBJECT_NOT_FOUND', '没有找到可关联的 Issue 或 PR。');
    }

    const relation = RELATIONS.has(body.relation)
      ? body.relation
      : object.objectType === 'pull_request'
        ? 'pull_request'
        : object.objectType === 'issue'
          ? 'issue'
          : 'related';

    const externalRow = await upsertExternalObject(user.id, object);

    await query(
      `INSERT INTO task_external_links (task_id, external_object_id, relation, created_by)
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (task_id, external_object_id, relation) DO NOTHING`,
      [targetTaskId, externalRow.id, relation, user.id]
    );

    await query(
      `INSERT INTO audit_log (user_id, action, entity_type, entity_id, metadata)
       VALUES ($1,'github.link_added','task',$2,$3::jsonb)`,
      [user.id, targetTaskId, JSON.stringify({
        externalObjectId: externalRow.id,
        repo: externalRow.repo_full_name,
        number: externalRow.number,
        type: externalRow.object_type,
        relation
      })]
    );

    const links = await listLinks(targetTaskId, user.id);
    return sendJson(res, 201, {
      link: externalObjectToApi(externalRow, relation),
      links
    });
  }

  res.setHeader('Allow', 'GET, POST');
  return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET、POST 请求。');
});
