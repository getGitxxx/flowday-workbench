export function sendJson(res, statusCode, payload, headers = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...headers
  });
  res.end(body);
}

export function sendError(res, statusCode, code, message, details = undefined) {
  sendJson(res, statusCode, {
    error: {
      code,
      message,
      ...(details ? { details } : {})
    }
  });
}

export async function readRawBody(req, { limitBytes = 2_000_000 } = {}) {
  if (Buffer.isBuffer(req.rawBody)) return req.rawBody.toString('utf8');
  if (typeof req.body === 'string') {
    req.rawBody = Buffer.from(req.body);
    return req.body;
  }
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    const raw = JSON.stringify(req.body);
    req.rawBody = Buffer.from(raw);
    return raw;
  }

  const chunks = [];
  let size = 0;

  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > limitBytes) {
      const error = new Error('Request body too large');
      error.statusCode = 413;
      error.code = 'BODY_TOO_LARGE';
      throw error;
    }
    chunks.push(buffer);
  }

  const rawBuffer = Buffer.concat(chunks);
  req.rawBody = rawBuffer;
  return rawBuffer.toString('utf8');
}

export async function readJsonBody(req, options = {}) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body) && !req.rawBody) {
    return req.body;
  }

  const raw = await readRawBody(req, options);
  const trimmed = raw.trim();
  if (!trimmed) return {};

  try {
    return JSON.parse(trimmed);
  } catch {
    const error = new Error('Invalid JSON body');
    error.statusCode = 400;
    error.code = 'INVALID_JSON';
    throw error;
  }
}

export function requireMethod(req, res, methods) {
  const allowed = Array.isArray(methods) ? methods : [methods];
  if (allowed.includes(req.method)) return true;

  res.setHeader('allow', allowed.join(', '));
  sendError(res, 405, 'METHOD_NOT_ALLOWED', `仅支持 ${allowed.join(', ')} 请求`);
  return false;
}

export function asyncHandler(handler) {
  return async (req, res) => {
    try {
      await handler(req, res);
    } catch (error) {
      const statusCode = Number(error.statusCode) || 500;
      const code = error.code || (statusCode === 500 ? 'INTERNAL_ERROR' : 'REQUEST_ERROR');
      if (statusCode >= 500) {
        console.error(JSON.stringify({
          level: 'error',
          message: error.message,
          stack: error.stack?.split('\n').slice(0, 8).join('\n')
        }));
      }
      if (!res.headersSent) {
        sendError(res, statusCode, code, statusCode >= 500 ? '服务器处理失败，请稍后重试。' : error.message);
      }
    }
  };
}
