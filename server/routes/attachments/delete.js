import { del } from '@vercel/blob';
import { requireUser } from '../../../lib/auth.js';
import { asyncHandler, readJsonBody, sendError, sendJson } from '../../../lib/http.js';
import { query } from '../../../lib/db.js';

export default asyncHandler(async function deleteAttachment(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;

  if (req.method !== 'POST' && req.method !== 'DELETE') {
    res.setHeader('Allow', 'POST, DELETE');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 POST 或 DELETE 请求。');
  }

  const body = req.method === 'DELETE' ? {} : await readJsonBody(req, { limitBytes: 8_000 });
  const url = new URL(req.url, 'http://localhost');
  const id = String(body.id || url.searchParams.get('id') || '');
  if (!id) return sendError(res, 400, 'ID_REQUIRED', '缺少附件 ID。');

  const result = await query(
    `UPDATE attachments
        SET deleted_at = now()
      WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL
      RETURNING *`,
    [id, user.id]
  );

  if (result.rowCount === 0) return sendError(res, 404, 'ATTACHMENT_NOT_FOUND', '附件不存在。');

  const attachment = result.rows[0];
  try {
    await del(attachment.pathname || attachment.url, { access: 'private' });
  } catch {
    // The database is already marked deleted; object-store cleanup can be retried later.
  }

  await query(
    `INSERT INTO audit_log (user_id, action, entity_type, entity_id, metadata)
     VALUES ($1,'attachment.deleted','task',$2,$3::jsonb)`,
    [user.id, attachment.task_id, JSON.stringify({ attachmentId: id, filename: attachment.filename })]
  );

  return sendJson(res, 200, { ok: true });
});
