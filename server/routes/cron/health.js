import { asyncHandler, sendError, sendJson } from '../../../lib/http.js';
import { requireCronSecret } from '../../../lib/auth.js';
import { query } from '../../../lib/db.js';

async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('allow', 'GET, POST');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET/POST 请求');
  }

  if (!requireCronSecret(req)) {
    return sendError(res, 401, 'UNAUTHORIZED_CRON', '无效或缺失的 Cron Secret。');
  }

  const result = await query("SELECT count(*)::int AS migrations FROM schema_migrations");
  return sendJson(res, 200, {
    ok: true,
    service: 'flowday-cron',
    time: new Date().toISOString(),
    migrations: result.rows[0].migrations
  });
}

export default asyncHandler(handler);
