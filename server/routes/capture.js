import crypto from 'node:crypto';
import { withTransaction } from '../../lib/db.js';
import { requireApiTokenUser } from '../../lib/auth.js';
import { asyncHandler, readJsonBody, sendError, sendJson } from '../../lib/http.js';
import { syncTasks } from '../../lib/tasks-repository.js';
import { parseQuickInput } from '../../js/parse-quick-input.js';
import { shanghaiDate } from '../../lib/day.js';

async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('allow', 'POST');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 POST 请求');
  }

  const user = await requireApiTokenUser(req, res);
  if (!user) return;

  const body = await readJsonBody(req, { limitBytes: 200_000 });
  const text = String(body.text || body.title || body.selection || '').trim();
  const sourceUrl = typeof body.url === 'string' ? body.url.slice(0, 2000) : null;

  if (!text && !sourceUrl) {
    return sendError(res, 400, 'EMPTY_CAPTURE', '捕获内容不能为空。');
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
    id: `cap_${crypto.randomUUID()}`,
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

  const result = await withTransaction((client) => syncTasks(client, user, [task], []));
  const saved = result.tasks.find((item) => item.id === task.id) || task;

  return sendJson(res, 201, { ok: true, task: saved, parsed });
}

export default asyncHandler(handler);
