import { requireUser } from '../../../lib/auth.js';
import { sendJson, sendError, asyncHandler } from '../../../lib/http.js';
import { query } from '../../../lib/db.js';
import { normalizeInboxRow } from '../../../lib/inbox.js';

const STATUSES = new Set(['unread', 'actioned', 'ignored']);
const SOURCES = new Set(['github', 'vercel', 'sentry', 'generic', 'system']);

export default asyncHandler(async function inboxCollection(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;

  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET 请求。');
  }

  const url = new URL(req.url, 'http://localhost');
  const status = url.searchParams.get('status') || 'all';
  const source = url.searchParams.get('source') || 'all';
  const limit = Math.min(Number(url.searchParams.get('limit') || 100) || 100, 200);

  const clauses = ['user_id = $1'];
  const params = [user.id];

  if (status !== 'all') {
    if (!STATUSES.has(status)) return sendError(res, 400, 'INVALID_STATUS', '状态筛选不合法。');
    params.push(status);
    clauses.push(`status = $${params.length}`);
  }

  if (source !== 'all') {
    if (!SOURCES.has(source)) return sendError(res, 400, 'INVALID_SOURCE', '来源筛选不合法。');
    params.push(source);
    clauses.push(`source = $${params.length}`);
  }

  const result = await query(
    `SELECT * FROM inbox_events
      WHERE ${clauses.join(' AND ')}
      ORDER BY last_seen_at DESC
      LIMIT $${params.length + 1}`,
    [...params, limit]
  );

  const counts = await query(
    `SELECT status, count(*)::int AS count
       FROM inbox_events
      WHERE user_id = $1
      GROUP BY status`,
    [user.id]
  );

  const countMap = { unread: 0, actioned: 0, ignored: 0, all: 0 };
  for (const row of counts.rows) {
    countMap[row.status] = row.count;
    countMap.all += row.count;
  }

  return sendJson(res, 200, {
    events: result.rows.map(normalizeInboxRow),
    counts: countMap
  });
});
