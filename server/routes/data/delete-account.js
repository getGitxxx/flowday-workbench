import { requireUser } from '../../../lib/auth.js';
import { sendJson, sendError, readJsonBody, asyncHandler } from '../../../lib/http.js';
import { query } from '../../../lib/db.js';

export default asyncHandler(async function deleteAccount(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 POST。');
  }

  const body = await readJsonBody(req, { limitBytes: 4_000 });
  if (body.confirm !== 'DELETE') {
    return sendError(res, 400, 'CONFIRM_TEXT_REQUIRED', '请输入 DELETE 确认账号数据删除。');
  }

  // audit_log.user_id is ON DELETE SET NULL, so the deletion record survives without user linkage.
  await query(
    `INSERT INTO audit_log (user_id,action,entity_type,entity_id,metadata)
     VALUES ($1,'account.data_deleted_requested','user',$3,$2::jsonb)`,
    [user.id, JSON.stringify({ at: new Date().toISOString() }), user.id]
  );

  // Users table cascades to all user-owned core data and sessions.
  await query(`DELETE FROM users WHERE id=$1`, [user.id]);

  const cookies = [
    'flowday_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0',
    'flowday_sync_decision=; Path=/; Max-Age=0'
  ];
  res.setHeader('Set-Cookie', cookies);
  return sendJson(res, 200, { ok: true, deleted: true });
});
