import { asyncHandler, sendJson } from '../../../lib/http.js';
import { clearedSessionCookie, revokeSession } from '../../../lib/auth.js';

async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('allow', 'POST');
    return sendJson(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: '仅支持 POST 请求' } });
  }

  await revokeSession(req);
  res.setHeader('set-cookie', clearedSessionCookie(req));
  return sendJson(res, 200, { ok: true });
}

export default asyncHandler(handler);
