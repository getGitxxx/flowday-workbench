import { requireUser } from '../../../lib/auth.js';
import { sendJson, sendError, readJsonBody, asyncHandler } from '../../../lib/http.js';
import { query } from '../../../lib/db.js';
import { normalizeInboxRow } from '../../../lib/inbox.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function getOwnedEvent(id, userId) {
  if (!UUID_RE.test(id)) return null;
  const result = await query(
    `SELECT * FROM inbox_events WHERE id=$1 AND user_id=$2`,
    [id, userId]
  );
  return result.rows[0] || null;
}

export default asyncHandler(async function inboxItem(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;

  const url = new URL(req.url, 'http://localhost');
  const id = String(req.query?.id || url.searchParams.get('id') || '');
  if (!UUID_RE.test(id)) return sendError(res, 400, 'INVALID_ID', '事件 ID 不合法。');

  const event = await getOwnedEvent(id, user.id);
  if (!event) return sendError(res, 404, 'EVENT_NOT_FOUND', '事件不存在。');

  if (req.method === 'GET') {
    return sendJson(res, 200, { event: normalizeInboxRow(event) });
  }

  if (req.method === 'PATCH' || req.method === 'POST') {
    const body = await readJsonBody(req, { limitBytes: 8_000 });
    const status = body.status;
    if (!['unread', 'actioned', 'ignored'].includes(status)) {
      return sendError(res, 400, 'INVALID_STATUS', '状态不合法。');
    }

    const result = await query(
      `UPDATE inbox_events
          SET status=$3,
              resolved_at = CASE WHEN $3 = 'unread' THEN NULL ELSE COALESCE(resolved_at, now()) END,
              task_id = COALESCE($4, task_id)
        WHERE id=$1 AND user_id=$2
        RETURNING *`,
      [id, user.id, status, body.taskId || null]
    );

    return sendJson(res, 200, { event: normalizeInboxRow(result.rows[0]) });
  }

  res.setHeader('Allow', 'GET, PATCH, POST');
  return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET、PATCH、POST 请求。');
});
