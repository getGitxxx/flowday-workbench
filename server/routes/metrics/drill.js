import { requireUser } from '../../../lib/auth.js';
import { sendJson, sendError, asyncHandler } from '../../../lib/http.js';
import { getDrilldown } from '../../../lib/metrics.js';

export default asyncHandler(async function metricsDrillRoute(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET 请求。');
  }

  const url = new URL(req.url, 'http://localhost');
  const type = url.searchParams.get('type') || '';
  const range = url.searchParams.get('range') || '30';

  try {
    const data = await getDrilldown(user.id, type, range);
    return sendJson(res, 200, data);
  } catch (error) {
    const status = error.statusCode || 500;
    return sendError(res, status, error.code || 'METRICS_ERROR', error.message);
  }
});
