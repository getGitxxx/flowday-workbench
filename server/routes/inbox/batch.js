import { requireUser } from '../../../lib/auth.js';
import { sendJson, sendError, readJsonBody, asyncHandler } from '../../../lib/http.js';
import { query } from '../../../lib/db.js';

const ACTIONS = {
  ignore: { status: 'ignored', resolved: true },
  restore: { status: 'unread', resolved: false },
  action: { status: 'actioned', resolved: true }
};

export default asyncHandler(async function inboxBatch(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 POST 请求。');
  }

  const body = await readJsonBody(req, { limitBytes: 32_000 });
  const ids = Array.isArray(body.ids) ? body.ids.filter((id) => typeof id === 'string').slice(0, 100) : [];
  const action = ACTIONS[body.action];

  if (!ids.length) return sendError(res, 400, 'IDS_REQUIRED', '请选择事件。');
  if (!action) return sendError(res, 400, 'INVALID_ACTION', '不支持的批量操作。');

  const result = await query(
    `UPDATE inbox_events
        SET status = $3,
            resolved_at = CASE WHEN $4 THEN now() ELSE NULL END
      WHERE user_id = $1
        AND id = ANY($2::uuid[])
      RETURNING id`,
    [user.id, ids, action.status, action.resolved]
  );

  return sendJson(res, 200, { ok: true, updated: result.rowCount });
});
