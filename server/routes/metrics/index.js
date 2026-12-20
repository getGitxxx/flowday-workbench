import { requireUser } from '../../../lib/auth.js';
import { sendJson, asyncHandler } from '../../../lib/http.js';
import { getMetrics, saveSnapshot } from '../../../lib/metrics.js';

export default asyncHandler(async function metricsRoute(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return sendJson(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: '仅支持 GET 请求。' } });
  }

  const url = new URL(req.url, 'http://localhost');
  const range = url.searchParams.get('range') || '30';
  const data = await getMetrics(user.id, range);

  // 快照用于后续周期对比；不影响实时聚合结果。
  await saveSnapshot(user.id, data).catch(() => {});

  return sendJson(res, 200, data);
});
