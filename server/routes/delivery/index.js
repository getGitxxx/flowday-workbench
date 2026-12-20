import { requireUser } from '../../../lib/auth.js';
import { sendJson, sendError, asyncHandler } from '../../../lib/http.js';
import { query } from '../../../lib/db.js';
import { syncDeliveryState } from '../../../lib/delivery-sync.js';

async function taskOwned(taskId, userId) {
  const result = await query(
    `SELECT id FROM tasks WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL`,
    [taskId, userId]
  );
  return result.rowCount > 0;
}

export default asyncHandler(async function deliveryDetail(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;

  if (req.method === 'POST') {
    const result = await syncDeliveryState();
    return sendJson(res, result.ok ? 200 : 502, result);
  }

  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET, POST');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET 或 POST 请求。');
  }

  const url = new URL(req.url, 'http://localhost');
  const taskId = String(req.query?.taskId || url.searchParams.get('taskId') || '');
  if (!taskId) return sendError(res, 400, 'TASK_ID_REQUIRED', '缺少任务 ID。');
  if (!(await taskOwned(taskId, user.id))) {
    return sendError(res, 404, 'TASK_NOT_FOUND', '任务不存在。');
  }

  const result = await query(
    `SELECT
       tel.relation,
       eo.id AS external_id,
       eo.object_type,
       eo.title,
       eo.state AS object_state,
       eo.url AS object_url,
       eo.last_synced_at,
       d.environment,
       d.state AS deployment_state,
       d.url AS deployment_url,
       d.inspector_url,
       d.commit_sha,
       d.commit_message,
       d.ready_at,
       d.synced_at AS deployment_synced_at,
       c.check_name,
       c.status AS check_status,
       c.conclusion,
       c.details_url,
       c.started_at,
       c.completed_at
     FROM task_external_links tel
     JOIN external_objects eo ON eo.id = tel.external_object_id
     LEFT JOIN deployments d ON d.external_object_id = eo.id
     LEFT JOIN ci_checks c ON c.external_object_id = eo.id
    WHERE tel.task_id = $1
      AND eo.user_id = $2
      AND (d.id IS NOT NULL OR c.id IS NOT NULL)
    ORDER BY COALESCE(d.created_at_external, c.completed_at, eo.last_synced_at) DESC
    LIMIT 50`,
    [taskId, user.id]
  );

  const deployments = [];
  const checks = [];

  for (const row of result.rows) {
    if (row.object_type === 'deployment' && row.environment) {
      deployments.push({
        externalId: row.external_id,
        environment: row.environment,
        state: row.deployment_state || row.object_state,
        url: row.deployment_url || row.object_url,
        inspectorUrl: row.inspector_url,
        commitSha: row.commit_sha,
        commitMessage: row.commit_message,
        readyAt: row.ready_at,
        syncedAt: row.deployment_synced_at || row.last_synced_at
      });
    }

    if (row.object_type === 'check_run' && row.check_name) {
      checks.push({
        externalId: row.external_id,
        name: row.check_name,
        status: row.check_status,
        conclusion: row.conclusion,
        state: row.object_state,
        url: row.details_url || row.object_url,
        commitSha: row.commit_sha,
        completedAt: row.completed_at,
        syncedAt: row.last_synced_at
      });
    }
  }

  const production = deployments.find((item) => item.environment === 'production') || null;
  const preview = deployments.find((item) => item.environment === 'preview') || null;
  const successfulProduction = production?.state === 'READY';

  return sendJson(res, 200, {
    deployments,
    checks,
    production,
    preview,
    canComplete: successfulProduction,
    syncedAt: deployments[0]?.syncedAt || checks[0]?.syncedAt || null
  });
});
