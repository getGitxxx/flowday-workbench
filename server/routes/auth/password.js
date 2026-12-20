import { query } from '../../../lib/db.js';
import { asyncHandler, readJsonBody, sendError, sendJson } from '../../../lib/http.js';
import { hashPassword, requireUser, verifyPassword } from '../../../lib/auth.js';

async function handler(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;

  if (req.method !== 'POST') {
    res.setHeader('allow', 'POST');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 POST 请求');
  }

  const body = await readJsonBody(req);
  const currentPassword = String(body.currentPassword || '');
  const newPassword = String(body.newPassword || '');

  if (newPassword.length < 10 || newPassword.length > 200) {
    return sendError(res, 400, 'WEAK_PASSWORD', '新密码至少 10 个字符。');
  }

  const result = await query('SELECT password_hash FROM users WHERE id = $1', [user.id]);
  const storedHash = result.rows[0]?.password_hash;
  const valid = await verifyPassword(currentPassword, storedHash);
  if (!valid) {
    return sendError(res, 401, 'INVALID_PASSWORD', '当前密码不正确。');
  }

  const passwordHash = await hashPassword(newPassword);
  await query('UPDATE users SET password_hash = $1 WHERE id = $2', [passwordHash, user.id]);
  await query(
    `INSERT INTO audit_log (user_id, action, entity_type, entity_id, metadata)
     VALUES ($1, 'auth.password_changed', 'user', $2, '{}'::jsonb)`,
    [user.id, user.id]
  );

  return sendJson(res, 200, { ok: true });
}

export default asyncHandler(handler);
