import { Readable } from 'node:stream';
import { get } from '@vercel/blob';
import { requireUser } from '../../../lib/auth.js';
import { asyncHandler, sendError } from '../../../lib/http.js';
import { query } from '../../../lib/db.js';
import { ALLOWED_TYPES, attachmentToApi, contentDisposition } from '../../../lib/attachments.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export default asyncHandler(async function downloadAttachment(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;

  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET 请求。');
  }

  const url = new URL(req.url, 'http://localhost');
  const id = String(req.query?.id || url.searchParams.get('id') || '');
  if (!UUID_RE.test(id)) return sendError(res, 400, 'INVALID_ID', '附件 ID 不合法。');

  const result = await query(
    `SELECT a.* FROM attachments a
      JOIN tasks t ON t.id = a.task_id
     WHERE a.id=$1
       AND a.user_id=$2
       AND a.deleted_at IS NULL
       AND t.deleted_at IS NULL`,
    [id, user.id]
  );

  const attachment = result.rows[0];
  if (!attachment) return sendError(res, 404, 'ATTACHMENT_NOT_FOUND', '附件不存在。');

  let blob;
  try {
    blob = await get(attachment.url || attachment.pathname, { access: 'private' });
  } catch {
    return sendError(res, 502, 'BLOB_DOWNLOAD_FAILED', '文件暂时无法从对象存储读取。');
  }

  if (!blob || blob.statusCode !== 200 || !blob.stream) {
    return sendError(res, 404, 'BLOB_NOT_FOUND', '对象存储中的文件不存在。');
  }

  const extension = `.${String(attachment.filename).split('.').pop()?.toLowerCase() || ''}`;
  const kind = ALLOWED_TYPES[extension]?.kind || 'file';

  res.writeHead(200, {
    'Content-Type': attachment.mime_type || 'application/octet-stream',
    'Content-Length': String(attachment.size_bytes || blob.blob?.size || ''),
    'Content-Disposition': contentDisposition(attachment.filename, kind),
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer'
  });

  Readable.fromWeb(blob.stream).on('error', () => {
    if (!res.headersSent) {
      sendError(res, 502, 'STREAM_ERROR', '文件传输中断。');
    } else {
      res.destroy();
    }
  }).pipe(res);
});
