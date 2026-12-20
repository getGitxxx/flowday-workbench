import { query } from '../../../lib/db.js';
import { asyncHandler, readJsonBody, sendError, sendJson } from '../../../lib/http.js';
import {
  createSession,
  isLoginRateLimited,
  recordLoginAttempt,
  sessionCookie,
  verifyPassword
} from '../../../lib/auth.js';

const DUMMY_HASH = 'scrypt$16384$8$1$00000000000000000000000000000000$00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000';

async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('allow', 'POST');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 POST 请求');
  }

  if (await isLoginRateLimited(req)) {
    return sendError(res, 429, 'TOO_MANY_ATTEMPTS', '失败次数过多，请 15 分钟后再试。');
  }

  const body = await readJsonBody(req);
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';

  if (!password || password.length > 200) {
    await recordLoginAttempt({ email, req, success: false });
    return sendError(res, 400, 'INVALID_CREDENTIALS', '请输入密码。');
  }

  const userResult = email
    ? await query('SELECT id, email, password_hash, display_name, role FROM users WHERE lower(email) = $1 LIMIT 1', [email])
    : await query('SELECT id, email, password_hash, display_name, role FROM users ORDER BY created_at ASC LIMIT 1');

  const user = userResult.rows[0];
  const passwordHash = user?.password_hash || DUMMY_HASH;
  const valid = await verifyPassword(password, passwordHash);

  if (!user || !valid) {
    await recordLoginAttempt({ userId: user?.id || null, email, req, success: false });
    return sendError(res, 401, 'INVALID_CREDENTIALS', '密码不正确，请重试。');
  }

  const token = await createSession(user.id, req);
  await recordLoginAttempt({ userId: user.id, email: user.email, req, success: true });

  res.setHeader('set-cookie', sessionCookie(token, req));
  return sendJson(res, 200, {
    user: {
      id: user.id,
      email: user.email,
      displayName: user.display_name,
      role: user.role
    }
  });
}

export default asyncHandler(handler);
