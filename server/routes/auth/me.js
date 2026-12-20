import { asyncHandler, sendJson } from '../../../lib/http.js';
import { getSessionUser } from '../../../lib/auth.js';

async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('allow', 'GET');
    return sendJson(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: '仅支持 GET 请求' } });
  }

  const user = await getSessionUser(req);
  if (!user) return sendJson(res, 401, { user: null });

  return sendJson(res, 200, {
    user: {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      role: user.role
    }
  });
}

export default asyncHandler(handler);
