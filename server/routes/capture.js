import crypto from 'node:crypto';
import { withTransaction, query } from '../../lib/db.js';
import { getApiTokenUser, requireUser } from '../../lib/auth.js';
import { asyncHandler, readJsonBody, sendError, sendJson } from '../../lib/http.js';
import { syncTasks, rowToTask } from '../../lib/tasks-repository.js';
import { parseQuickInput } from '../../js/parse-quick-input.js';
import { shanghaiDate } from '../../lib/day.js';

const NONCE_RE = /^[A-Za-z0-9_-]{8,100}$/;

function deterministicCaptureTaskId(userId, nonce) {
  const hash = crypto.createHash('sha256').update(`${userId}:capture:${nonce}`).digest('hex').slice(0, 32);
  return `cap_${hash}`;
}

async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('allow', 'POST');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 POST 请求');
  }

  // External bookmarklets use API tokens; the first-party PWA uses the session cookie.
  const user = (await getApiTokenUser(req)) || (await requireUser(req, res));
  if (!user) return;

  const body = await readJsonBody(req, { limitBytes: 200_000 });
  const text = String(body.text || body.title || body.selection || '').trim();
  const sourceUrl = typeof body.url === 'string' ? body.url.slice(0, 2000) : null;

  if (!text && !sourceUrl) {
    return sendError(res, 400, 'EMPTY_CAPTURE', '捕获内容不能为空。');
  }

  let clientNonce = null;
  if (body.clientNonce !== undefined && body.clientNonce !== null && body.clientNonce !== '') {
    clientNonce = String(body.clientNonce);
    if (!NONCE_RE.test(clientNonce)) {
      return sendError(res, 400, 'INVALID_NONCE', 'clientNonce 长度需为 8–100，仅允许字母、数字、_ 和 -。');
    }

    const prior = await query(
      `SELECT cr.task_id, t.*
         FROM capture_requests cr
         LEFT JOIN tasks t ON t.id = cr.task_id AND t.user_id = cr.user_id
        WHERE cr.user_id=$1 AND cr.client_nonce=$2`,
      [user.id, clientNonce]
    );
    if (prior.rowCount) {
      const row = prior.rows[0];
      const task = row.id ? rowToTask(row) : { id: row.taskId || row.task_id };
      return sendJson(res, 200, { ok: true, task, idempotent: true });
    }
  }

  // Vercel functions run in UTC; capture due dates must use the owner's
  // Asia/Shanghai calendar day. Noon +08:00 keeps UTC local-date getters stable.
  const today = new Date(`${shanghaiDate()}T12:00:00+08:00`);
  const parsed = parseQuickInput(text || sourceUrl || '', { today });
  const now = Date.now();
  const source = {
    type: body.sourceType || 'api',
    url: sourceUrl,
    selection: typeof body.selection === 'string' ? body.selection.slice(0, 5000) : null,
    capturedAt: new Date(now).toISOString(),
    repo: parsed.repo,
    prNumber: parsed.prNumber,
    issueNumber: parsed.issueNumber
  };

  const task = {
    id: clientNonce ? deterministicCaptureTaskId(user.id, clientNonce) : `cap_${crypto.randomUUID()}`,
    title: (body.title || parsed.title || sourceUrl || '快速捕获').toString().slice(0, 120),
    note: [parsed.note, sourceUrl ? `来源：${sourceUrl}` : '', body.selection ? `\n> ${String(body.selection).slice(0, 2000)}` : '']
      .filter(Boolean)
      .join('\n')
      .slice(0, 10_000),
    status: body.status || parsed.status || 'todo',
    priority: body.priority || parsed.priority || 'normal',
    tags: parsed.tags,
    dueDate: body.dueDate || parsed.dueDate,
    createdAt: now,
    updatedAt: now,
    completedAt: (body.status || parsed.status) === 'done' ? now : null,
    archived: false,
    sortIndex: 0,
    source
  };

  const result = await withTransaction(async (client) => {
    const syncResult = await syncTasks(client, user, [task], []);
    if (clientNonce) {
      await client.query(
        `INSERT INTO capture_requests (user_id, client_nonce, task_id)
         VALUES ($1, $2, $3)
         ON CONFLICT (user_id, client_nonce) DO NOTHING`,
        [user.id, clientNonce, task.id]
      );
    }
    return syncResult;
  });
  const saved = result.tasks.find((item) => item.id === task.id) || task;

  return sendJson(res, 201, { ok: true, task: saved, parsed });
}

export default asyncHandler(handler);
