import crypto from 'node:crypto';
import { put } from '@vercel/blob';
import { requireUser } from '../../../lib/auth.js';
import { asyncHandler, readRawBody, sendError, sendJson } from '../../../lib/http.js';
import { query } from '../../../lib/db.js';
import { MAX_FILE_SIZE, attachmentToApi, sanitizeFilename, validateAttachment } from '../../../lib/attachments.js';

async function userOwnsTask(taskId, userId) {
  const result = await query(
    `SELECT id FROM tasks WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL`,
    [taskId, userId]
  );
  return result.rowCount > 0;
}

export default asyncHandler(async function attachmentsCollection(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;

  const url = new URL(req.url, 'http://localhost');
  const taskId = String(
    req.query?.taskId ||
    url.searchParams.get('taskId') ||
    req.headers['x-task-id'] ||
    ''
  );

  if (req.method === 'GET') {
    if (!taskId) return sendError(res, 400, 'TASK_ID_REQUIRED', '缺少任务 ID。');
    if (!(await userOwnsTask(taskId, user.id))) {
      return sendError(res, 404, 'TASK_NOT_FOUND', '任务不存在。');
    }

    const result = await query(
      `SELECT * FROM attachments
        WHERE task_id=$1 AND user_id=$2 AND deleted_at IS NULL
        ORDER BY created_at DESC`,
      [taskId, user.id]
    );
    return sendJson(res, 200, { attachments: result.rows.map(attachmentToApi) });
  }

  if (req.method === 'POST') {
    if (!taskId) return sendError(res, 400, 'TASK_ID_REQUIRED', '缺少任务 ID。');
    if (!(await userOwnsTask(taskId, user.id))) {
      return sendError(res, 404, 'TASK_NOT_FOUND', '任务不存在。');
    }

    let rawFilename = String(
      req.headers['x-file-name'] ||
      url.searchParams.get('filename') ||
      'attachment'
    );
    try {
      rawFilename = decodeURIComponent(rawFilename);
    } catch {
      // Keep the raw header if it is not valid percent-encoding.
    }

    await readRawBody(req, { limitBytes: MAX_FILE_SIZE + 1024 });
    const buffer = req.rawBody;
    const checked = validateAttachment(rawFilename, buffer);
    const attachmentId = crypto.randomUUID();
    const safeFilename = sanitizeFilename(checked.filename);
    const intendedPathname = `${user.id}/${taskId}/${attachmentId}-${safeFilename}`;

    let blob;
    try {
      blob = await put(intendedPathname, buffer, {
        access: 'private',
        contentType: checked.mimeType,
        addRandomSuffix: false,
        cacheControlMaxAge: 60 * 60
      });
    } catch (error) {
      console.error(JSON.stringify({ level: 'error', message: 'blob upload failed', code: error.code }));
      return sendError(res, 502, 'BLOB_UPLOAD_FAILED', '文件存储失败，请稍后重试。');
    }

    const isSearchableText = checked.mimeType.startsWith('text/')
      || ['application/json', 'application/csv'].includes(checked.mimeType);
    const searchText = isSearchableText
      ? buffer.toString('utf8').slice(0, 200_000)
      : null;

    const inserted = await query(
      `INSERT INTO attachments (
         id, task_id, user_id, storage_provider, pathname, url,
         filename, mime_type, size_bytes, visibility, metadata, search_text
       ) VALUES ($1,$2,$3,'vercel_blob',$4,$5,$6,$7,$8,'private',$9::jsonb,$10)
       RETURNING *`,
      [
        attachmentId,
        taskId,
        user.id,
        blob.pathname || intendedPathname,
        blob.url,
        safeFilename,
        checked.mimeType,
        buffer.length,
        JSON.stringify({ kind: checked.kind, etag: blob.etag || null }),
        searchText
      ]
    );

    await query(
      `INSERT INTO audit_log (user_id, action, entity_type, entity_id, metadata)
       VALUES ($1,'attachment.uploaded','task',$2,$3::jsonb)`,
      [user.id, taskId, JSON.stringify({ attachmentId, filename: safeFilename, size: buffer.length })]
    );

    return sendJson(res, 201, { attachment: attachmentToApi(inserted.rows[0]) });
  }

  res.setHeader('Allow', 'GET, POST');
  return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET、POST 请求。');
});
