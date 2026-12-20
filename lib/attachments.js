import path from 'node:path';

export const MAX_FILE_SIZE = 3_500_000;

export const ALLOWED_TYPES = {
  '.png': { mime: 'image/png', kind: 'image' },
  '.jpg': { mime: 'image/jpeg', kind: 'image' },
  '.jpeg': { mime: 'image/jpeg', kind: 'image' },
  '.webp': { mime: 'image/webp', kind: 'image' },
  '.gif': { mime: 'image/gif', kind: 'image' },
  '.txt': { mime: 'text/plain; charset=utf-8', kind: 'text' },
  '.md': { mime: 'text/markdown; charset=utf-8', kind: 'text' },
  '.csv': { mime: 'text/csv; charset=utf-8', kind: 'text' },
  '.json': { mime: 'application/json; charset=utf-8', kind: 'text' }
};

export function sanitizeFilename(filename) {
  const base = path.basename(String(filename || 'file'))
    .normalize('NFKC')
    .replace(/[\u0000-\u001f/\\:*?"<>|]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 110);
  return base || 'file';
}

function startsWithBytes(buffer, bytes, offset = 0) {
  return bytes.every((byte, index) => buffer[offset + index] === byte);
}

function isValidUtf8(buffer) {
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    decoder.decode(buffer);
    return true;
  } catch {
    return false;
  }
}

export function validateAttachment(filename, buffer) {
  const safeName = sanitizeFilename(filename);
  const extension = path.extname(safeName).toLowerCase();
  const spec = ALLOWED_TYPES[extension];

  if (!spec) {
    const error = new Error('仅支持 PNG、JPEG、WebP、GIF、TXT、Markdown、CSV 或 JSON 文件。');
    error.statusCode = 415;
    error.code = 'FILE_TYPE_NOT_ALLOWED';
    throw error;
  }

  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    const error = new Error('文件内容为空。');
    error.statusCode = 400;
    error.code = 'EMPTY_FILE';
    throw error;
  }

  if (buffer.length > MAX_FILE_SIZE) {
    const error = new Error(`文件超过 ${Math.round(MAX_FILE_SIZE / 1_000_000)}MB 限制。`);
    error.statusCode = 413;
    error.code = 'FILE_TOO_LARGE';
    throw error;
  }

  if (spec.kind === 'image') {
    const valid =
      (extension === '.png' && startsWithBytes(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ||
      ((extension === '.jpg' || extension === '.jpeg') && startsWithBytes(buffer, [0xff, 0xd8, 0xff])) ||
      (extension === '.gif' && (startsWithBytes(buffer, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) || startsWithBytes(buffer, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))) ||
      (extension === '.webp' && buffer.length > 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP');

    if (!valid) {
      const error = new Error('图片内容与扩展名不匹配，已拒绝上传。');
      error.statusCode = 415;
      error.code = 'FILE_CONTENT_MISMATCH';
      throw error;
    }
  } else if (!isValidUtf8(buffer)) {
    const error = new Error('文本文件必须是有效的 UTF-8 编码。');
    error.statusCode = 415;
    error.code = 'FILE_ENCODING_UNSUPPORTED';
    throw error;
  }

  if (extension === '.json') {
    try {
      JSON.parse(buffer.toString('utf8'));
    } catch {
      const error = new Error('JSON 文件格式不正确。');
      error.statusCode = 400;
      error.code = 'INVALID_JSON_FILE';
      throw error;
    }
  }

  return { filename: safeName, extension, mimeType: spec.mime, kind: spec.kind };
}

export function attachmentToApi(row) {
  return {
    id: row.id,
    taskId: row.task_id,
    filename: row.filename,
    mimeType: row.mime_type,
    sizeBytes: Number(row.size_bytes),
    visibility: row.visibility,
    createdAt: row.created_at,
    downloadUrl: `/api/attachments/download?id=${encodeURIComponent(row.id)}`
  };
}

export function contentDisposition(filename, kind) {
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  const disposition = kind === 'image' ? 'inline' : 'attachment';
  return `${disposition}; filename="attachment"; filename*=UTF-8''${encoded}`;
}
