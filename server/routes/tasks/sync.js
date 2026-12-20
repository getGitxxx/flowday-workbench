import { withTransaction } from '../../../lib/db.js';
import { requireUser } from '../../../lib/auth.js';
import { asyncHandler, readJsonBody, sendError, sendJson } from '../../../lib/http.js';
import { listTasks, syncTasks } from '../../../lib/tasks-repository.js';

async function handler(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;

  if (req.method === 'GET') {
    const summary = new URL(req.url, 'http://localhost').searchParams.get('summary') === '1';
    const tasks = await withTransaction((client) => listTasks(client, user.id, { summary }));
    return sendJson(res, 200, { tasks, serverTime: new Date().toISOString() });
  }

  if (req.method !== 'POST') {
    res.setHeader('allow', 'GET, POST');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET/POST 请求');
  }

  const body = await readJsonBody(req, { limitBytes: 8_000_000 });
  const incomingTasks = Array.isArray(body.tasks) ? body.tasks : [];
  const deletedIds = Array.isArray(body.deletedIds) ? body.deletedIds : [];

  if (incomingTasks.length > 3000) {
    return sendError(res, 413, 'TOO_MANY_TASKS', '单次最多同步 3000 条任务。');
  }

  const summary = body.summary === true;
  const result = await withTransaction((client) =>
    syncTasks(client, user, incomingTasks, deletedIds, { summary })
  );

  return sendJson(res, 200, {
    ok: true,
    ...result,
    serverTime: new Date().toISOString()
  });
}

export default asyncHandler(handler);
