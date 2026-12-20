import { requireUser } from '../../../lib/auth.js';
import { sendJson, asyncHandler } from '../../../lib/http.js';
import { query } from '../../../lib/db.js';
import { parsePagination } from '../../../lib/validation.js';

export default asyncHandler(async function auditRoute(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return sendJson(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: '仅支持 GET。' } });
  }

  const url = new URL(req.url, 'http://localhost');
  const { limit } = parsePagination(url, { defaultLimit: 100, maxLimit: 200 });
  const action = url.searchParams.get('action');

  const params = [user.id, limit];
  let where = 'user_id=$1';
  if (action && /^[\w.:-]{1,100}$/.test(action)) {
    params.push(action);
    where += ` AND action=$${params.length}`;
  }

  const result = await query(
    `SELECT id,action,entity_type,entity_id,metadata,created_at
       FROM audit_log
      WHERE ${where}
      ORDER BY created_at DESC, id DESC
      LIMIT $2`,
    params
  );

  return sendJson(res, 200, {
    events: result.rows.map((row) => ({
      id: row.id,
      action: row.action,
      entityType: row.entity_type,
      entityId: row.entity_id,
      metadata: row.metadata,
      createdAt: row.created_at
    }))
  });
});
