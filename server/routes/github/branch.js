import { requireUser } from '../../../lib/auth.js';
import { sendJson, sendError, readJsonBody, asyncHandler } from '../../../lib/http.js';
import { query } from '../../../lib/db.js';
import { GitHubApiError, createTaskBranch } from '../../../lib/github.js';

export default asyncHandler(async function githubBranch(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 POST 请求。');
  }

  const body = await readJsonBody(req, { limitBytes: 16_000 });
  const taskId = String(body.taskId || '');
  const repo = String(body.repo || '').trim();

  if (!taskId || !repo) {
    return sendError(res, 400, 'MISSING_FIELDS', '请选择仓库并提供任务 ID。');
  }

  const taskResult = await query(
    `SELECT id, title FROM tasks WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL`,
    [taskId, user.id]
  );
  const task = taskResult.rows[0];
  if (!task) return sendError(res, 404, 'TASK_NOT_FOUND', '任务不存在。');

  try {
    const branch = await createTaskBranch({
      taskId: task.id,
      title: task.title,
      repoFullName: repo,
      baseBranch: String(body.baseBranch || ''),
      userId: user.id
    });
    return sendJson(res, branch.existed ? 200 : 201, branch);
  } catch (error) {
    if (error instanceof GitHubApiError) {
      return sendError(res, error.status, error.code, error.message);
    }
    throw error;
  }
});
