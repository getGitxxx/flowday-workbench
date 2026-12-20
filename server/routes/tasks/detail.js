import { requireUser } from '../../../lib/auth.js';
import { sendJson, sendError, asyncHandler } from '../../../lib/http.js';
import { withTransaction } from '../../../lib/db.js';
import { getTaskDetail } from '../../../lib/tasks-repository.js';

export default asyncHandler(async function taskDetail(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;

  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET 请求。');
  }

  const url = new URL(req.url, 'http://localhost');
  const id = String(req.query?.id || url.searchParams.get('id') || '');
  if (!id) return sendError(res, 400, 'TASK_ID_REQUIRED', '缺少任务 ID。');

  const task = await withTransaction((client) => getTaskDetail(client, user.id, id));
  if (!task) return sendError(res, 404, 'TASK_NOT_FOUND', '任务不存在。');

  return sendJson(res, 200, { task });
});
