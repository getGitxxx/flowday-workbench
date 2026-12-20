import { requireUser } from '../../../lib/auth.js';
import { sendJson, sendError, asyncHandler } from '../../../lib/http.js';
import { query } from '../../../lib/db.js';

export default asyncHandler(async function deliverySummary(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;

  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET 请求。');
  }

  const deployments = await query(
    `SELECT DISTINCT ON (tel.task_id)
       tel.task_id,
       d.environment,
       d.state,
       d.url,
       d.commit_sha,
       d.synced_at
     FROM task_external_links tel
     JOIN deployments d ON d.external_object_id = tel.external_object_id
     JOIN external_objects eo ON eo.id = tel.external_object_id
    WHERE eo.user_id = $1 AND tel.relation = 'deployment'
    ORDER BY tel.task_id, d.created_at_external DESC`,
    [user.id]
  );

  const checks = await query(
    `SELECT DISTINCT ON (tel.task_id, c.check_name)
       tel.task_id, c.check_name, c.status, c.conclusion, c.details_url
     FROM task_external_links tel
     JOIN ci_checks c ON c.external_object_id = tel.external_object_id
     JOIN external_objects eo ON eo.id = tel.external_object_id
    WHERE eo.user_id = $1
    ORDER BY tel.task_id, c.check_name, c.completed_at DESC`,
    [user.id]
  );

  const tasks = {};
  for (const row of deployments.rows) {
    tasks[row.task_id] = tasks[row.task_id] || { deployments: [], checks: [] };
    tasks[row.task_id].deployments.push({
      environment: row.environment,
      state: row.state,
      url: row.url,
      commitSha: row.commit_sha,
      syncedAt: row.synced_at
    });
  }

  for (const row of checks.rows) {
    tasks[row.task_id] = tasks[row.task_id] || { deployments: [], checks: [] };
    tasks[row.task_id].checks.push({
      name: row.check_name,
      status: row.status,
      conclusion: row.conclusion,
      url: row.details_url
    });
  }

  return sendJson(res, 200, { tasks });
});
