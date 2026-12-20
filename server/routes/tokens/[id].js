import { query } from '../../../lib/db.js';
import { requireUser } from '../../../lib/auth.js';
import { asyncHandler, sendJson } from '../../../lib/http.js';

async function handler(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;

  if (req.method !== 'DELETE' && req.method !== 'POST') {
    res.setHeader('allow', 'DELETE, POST');
    return sendJson(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: '仅支持 DELETE/POST' } });
  }

  const id = String(req.query?.id || '');
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return sendJson(res, 400, { error: { code: 'INVALID_ID', message: 'Token ID 不合法。' } });
  }

  await query(
    `UPDATE api_tokens
     SET revoked_at = now()
     WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL`,
    [id, user.id]
  );

  return sendJson(res, 200, { ok: true });
}

export default asyncHandler(handler);
