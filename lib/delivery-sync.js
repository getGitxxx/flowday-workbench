import { query, withTransaction } from './db.js';
import { githubFetch, getOwnerUserId } from './github.js';
import { upsertInboxEvent } from './inbox.js';
import {
  extractPullRequestNumbers,
  listVercelDeployments,
  normalizeVercelDeployment,
  vercelConfigured
} from './vercel.js';

async function upsertVercelDeploymentObject(client, userId, deployment) {
  const result = await client.query(
    `INSERT INTO external_objects (
       user_id, provider, object_type, repo_full_name, external_id,
       title, state, url, commit_sha, payload, external_updated_at, last_synced_at
     ) VALUES ($1,'vercel','deployment',$2,$3,$4,$5,$6,$7,$8::jsonb,$9,now())
     ON CONFLICT (user_id, provider, object_type, external_id)
     DO UPDATE SET
       repo_full_name = EXCLUDED.repo_full_name,
       title = EXCLUDED.title,
       state = EXCLUDED.state,
       url = EXCLUDED.url,
       commit_sha = EXCLUDED.commit_sha,
       payload = EXCLUDED.payload,
       external_updated_at = EXCLUDED.external_updated_at,
       last_synced_at = now(),
       updated_at = now()
     RETURNING id`,
    [
      userId,
      deployment.repoFullName,
      deployment.deploymentId,
      `${deployment.environment} deployment ${deployment.commitSha?.slice(0, 7) || ''}`.trim(),
      deployment.state,
      deployment.url,
      deployment.commitSha,
      JSON.stringify(deployment.meta),
      deployment.createdAtExternal
    ]
  );
  return result.rows[0].id;
}

async function findTasksForPullRequests(client, userId, pullNumbers, repoFullName) {
  if (!pullNumbers.length) return [];

  const result = await client.query(
    `SELECT DISTINCT tel.task_id
       FROM task_external_links tel
       JOIN external_objects eo ON eo.id = tel.external_object_id
      WHERE eo.user_id = $1
        AND eo.provider = 'github'
        AND eo.object_type = 'pull_request'
        AND eo.number = ANY($2::int[])
        AND ($3::text IS NULL OR eo.repo_full_name = $3)`,
    [userId, pullNumbers, repoFullName || null]
  );

  if (result.rowCount > 0) return result.rows.map((row) => row.task_id);

  // Fallback for tasks created by quick-capture before an explicit GitHub link.
  const fallback = await client.query(
    `SELECT id AS task_id FROM tasks
      WHERE user_id = $1
        AND deleted_at IS NULL
        AND source->>'prNumber' = ANY($2::text[])`,
    [userId, pullNumbers.map(String)]
  );
  return fallback.rows.map((row) => row.task_id);
}

async function linkObjectToTasks(client, taskIds, externalObjectId, relation) {
  for (const taskId of taskIds) {
    await client.query(
      `INSERT INTO task_external_links (task_id, external_object_id, relation)
       VALUES ($1,$2,$3)
       ON CONFLICT (task_id, external_object_id, relation) DO NOTHING`,
      [taskId, externalObjectId, relation]
    );
  }
}

export async function syncVercelDeployments({ limit = 15 } = {}) {
  if (!vercelConfigured()) {
    const error = new Error('VERCEL_TOKEN or VERCEL_PROJECT_ID is not configured.');
    error.code = 'VERCEL_NOT_CONFIGURED';
    throw error;
  }

  const userId = await getOwnerUserId();
  if (!userId) throw new Error('No Flowday user available for deployment sync.');

  const deployments = (await listVercelDeployments(limit)).map(normalizeVercelDeployment);
  let linkedCount = 0;

  for (const deployment of deployments) {
    await withTransaction(async (client) => {
      const previous = await client.query(
        `SELECT state FROM deployments WHERE deployment_id=$1`,
        [deployment.deploymentId]
      );
      const previousState = previous.rows[0]?.state || null;
      const externalObjectId = await upsertVercelDeploymentObject(client, userId, deployment);

      await client.query(
        `INSERT INTO deployments (
           external_object_id, deployment_id, project_id, environment, state,
           url, inspector_url, commit_sha, commit_message, target, creator,
           meta, created_at_external, ready_at, synced_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,now())
         ON CONFLICT (deployment_id) DO UPDATE SET
           external_object_id = EXCLUDED.external_object_id,
           project_id = EXCLUDED.project_id,
           environment = EXCLUDED.environment,
           state = EXCLUDED.state,
           url = EXCLUDED.url,
           inspector_url = EXCLUDED.inspector_url,
           commit_sha = EXCLUDED.commit_sha,
           commit_message = EXCLUDED.commit_message,
           target = EXCLUDED.target,
           creator = EXCLUDED.creator,
           meta = EXCLUDED.meta,
           created_at_external = EXCLUDED.created_at_external,
           ready_at = EXCLUDED.ready_at,
           synced_at = now()`,
        [
          externalObjectId,
          deployment.deploymentId,
          deployment.projectId,
          deployment.environment,
          deployment.state,
          deployment.url,
          deployment.inspectorUrl,
          deployment.commitSha,
          deployment.commitMessage,
          deployment.target,
          deployment.creator,
          JSON.stringify(deployment.meta),
          deployment.createdAtExternal,
          deployment.readyAt
        ]
      );

      const pullNumbers = extractPullRequestNumbers(deployment.commitMessage, deployment.meta);
      const taskIds = await findTasksForPullRequests(
        client,
        userId,
        pullNumbers,
        deployment.repoFullName
      );

      if (taskIds.length) {
        await linkObjectToTasks(client, taskIds, externalObjectId, 'deployment');
        linkedCount += taskIds.length;
      }

      const changed = Boolean(previousState) && previousState !== deployment.state;
      if (changed && (deployment.state === 'ERROR' || deployment.state === 'CANCELED' ||
        (deployment.state === 'READY' && deployment.environment === 'production'))) {
        const failed = deployment.state === 'ERROR';
        await upsertInboxEvent(client, userId, {
          source: 'vercel',
          eventType: `deployment.${deployment.state.toLowerCase()}`,
          severity: failed ? 'error' : deployment.state === 'CANCELED' ? 'warning' : 'success',
          title: failed
            ? `生产部署失败 · ${deployment.commitSha?.slice(0, 7) || deployment.deploymentId.slice(0, 7)}`
            : deployment.state === 'CANCELED'
              ? `部署已取消 · ${deployment.commitSha?.slice(0, 7) || ''}`
              : `生产部署已就绪 · ${deployment.commitSha?.slice(0, 7) || ''}`,
          summary: deployment.commitMessage || deployment.repoFullName || '',
          url: deployment.url || deployment.inspectorUrl,
          repoFullName: deployment.repoFullName,
          externalObjectId,
          taskId: taskIds[0] || null,
          fingerprint: `vercel:deployment:${deployment.deploymentId}`,
          payload: {
            deploymentId: deployment.deploymentId,
            environment: deployment.environment,
            previousState,
            state: deployment.state,
            commitSha: deployment.commitSha,
            inspectorUrl: deployment.inspectorUrl
          }
        });
      }
    });
  }

  return { deployments: deployments.length, taskLinks: linkedCount };
}

async function upsertCheckRun(client, userId, sha, repoFullName, check) {
  const externalId = `check:${check.id}`;
  const previous = await client.query(
    `SELECT c.conclusion, c.status
       FROM ci_checks c
       JOIN external_objects eo ON eo.id = c.external_object_id
      WHERE eo.user_id=$1 AND eo.external_id=$2`,
    [userId, externalId]
  );
  const previousState = previous.rows[0]?.conclusion || previous.rows[0]?.status || null;

  const objectResult = await client.query(
    `INSERT INTO external_objects (
       user_id, provider, object_type, repo_full_name, external_id,
       title, state, url, commit_sha, payload, external_updated_at, last_synced_at
     ) VALUES ($1,'github','check_run',$2,$3,$4,$5,$6,$7,$8::jsonb,$9,now())
     ON CONFLICT (user_id, provider, object_type, external_id)
     DO UPDATE SET
       title = EXCLUDED.title,
       state = EXCLUDED.state,
       url = EXCLUDED.url,
       commit_sha = EXCLUDED.commit_sha,
       payload = EXCLUDED.payload,
       last_synced_at = now(),
       updated_at = now()
     RETURNING id`,
    [
      userId,
      repoFullName,
      externalId,
      check.name || check.app?.name || 'Check',
      check.conclusion || check.status || 'unknown',
      check.html_url || null,
      sha,
      JSON.stringify({ app: check.app?.name || null }),
      check.completed_at || check.started_at || null
    ]
  );

  const externalObjectId = objectResult.rows[0].id;

  await client.query(
    `INSERT INTO ci_checks (
       external_object_id, check_name, status, conclusion, details_url,
       commit_sha, started_at, completed_at, raw
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)
     ON CONFLICT (external_object_id) DO UPDATE SET
       check_name = EXCLUDED.check_name,
       status = EXCLUDED.status,
       conclusion = EXCLUDED.conclusion,
       details_url = EXCLUDED.details_url,
       commit_sha = EXCLUDED.commit_sha,
       started_at = EXCLUDED.started_at,
       completed_at = EXCLUDED.completed_at,
       raw = EXCLUDED.raw`,
    [
      externalObjectId,
      check.name || check.app?.name || 'Check',
      check.status || null,
      check.conclusion || null,
      check.html_url || null,
      sha,
      check.started_at || null,
      check.completed_at || null,
      JSON.stringify(check)
    ]
  );

  return { externalObjectId, previousState };
}

async function findTasksForCommit(client, sha) {
  const result = await client.query(
    `SELECT DISTINCT tel.task_id
       FROM task_external_links tel
       JOIN deployments d ON d.external_object_id = tel.external_object_id
      WHERE d.commit_sha = $1
        AND tel.relation = 'deployment'`,
    [sha]
  );
  return result.rows.map((row) => row.task_id);
}

export async function syncGitHubChecks({ shaLimit = 5 } = {}) {
  const userId = await getOwnerUserId();
  if (!userId) throw new Error('No Flowday user available for check sync.');

  const shasResult = await query(
    `SELECT d.commit_sha,
            MAX(eo.repo_full_name) AS repo_full_name
       FROM deployments d
       JOIN external_objects eo ON eo.id = d.external_object_id
      WHERE d.commit_sha IS NOT NULL
      GROUP BY d.commit_sha
      ORDER BY MAX(d.created_at_external) DESC
      LIMIT $1`,
    [shaLimit]
  );

  let checkCount = 0;
  for (const row of shasResult.rows) {
    const [owner, repo] = String(row.repo_full_name || 'getGitxxx/flowday-workbench').split('/');
    const repoFullName = `${owner}/${repo}`;
    const sha = row.commit_sha;

    const [runs, statuses] = await Promise.all([
      githubFetch(`/repos/${repoFullName}/commits/${sha}/check-runs?per_page=50`)
        .then((data) => data.check_runs || [])
        .catch(() => []),
      githubFetch(`/repos/${repoFullName}/commits/${sha}/status`)
        .then((data) => data.statuses || [])
        .catch(() => [])
    ]);

    await withTransaction(async (client) => {
      const taskIds = await findTasksForCommit(client, sha);

      for (const run of runs) {
        const { externalObjectId: objectId, previousState } = await upsertCheckRun(client, userId, sha, repoFullName, run);
        if (taskIds.length) await linkObjectToTasks(client, taskIds, objectId, 'related');
        const conclusion = run.conclusion || run.status;
        if (['failure', 'timed_out', 'action_required', 'cancelled'].includes(conclusion) &&
          previousState !== conclusion) {
          await upsertInboxEvent(client, userId, {
            source: 'github',
            eventType: `check.${conclusion}`,
            severity: conclusion === 'cancelled' ? 'warning' : 'error',
            title: `CI ${conclusion} · ${run.name || '检查失败'}`,
            summary: `${repoFullName} @ ${sha.slice(0, 7)}`,
            url: run.html_url || null,
            repoFullName,
            externalObjectId: objectId,
            taskId: taskIds[0] || null,
            fingerprint: `github:check:${run.id}`,
            payload: { sha, conclusion, name: run.name, detailsUrl: run.html_url }
          });
        }
        checkCount += 1;
      }

      for (const status of statuses) {
        const synthetic = {
          id: `status-${sha.slice(0, 12)}-${status.context}`,
          name: status.context,
          status: 'completed',
          conclusion: status.state,
          html_url: status.target_url,
          started_at: status.created_at,
          completed_at: status.updated_at
        };
        const { externalObjectId: objectId, previousState } = await upsertCheckRun(client, userId, sha, repoFullName, synthetic);
        if (taskIds.length) await linkObjectToTasks(client, taskIds, objectId, 'related');
        if (['failure', 'error'].includes(status.state) && previousState !== status.state) {
          await upsertInboxEvent(client, userId, {
            source: 'github',
            eventType: `status.${status.state}`,
            severity: 'error',
            title: `CI ${status.state} · ${status.context}`,
            summary: `${repoFullName} @ ${sha.slice(0, 7)}`,
            url: status.target_url || null,
            repoFullName,
            externalObjectId: objectId,
            taskId: taskIds[0] || null,
            fingerprint: `github:status:${sha}:${status.context}`,
            payload: { sha, state: status.state, context: status.context }
          });
        }
        checkCount += 1;
      }
    });
  }

  return { commits: shasResult.rowCount, checks: checkCount };
}

export async function recordSyncFailure(source, error) {
  const userId = await getOwnerUserId().catch(() => null);
  await query(
    `INSERT INTO audit_log (user_id, action, entity_type, entity_id, metadata)
     VALUES ($1,'delivery_sync.failed','integration',$2,$3::jsonb)`,
    [
      userId,
      source,
      JSON.stringify({
        source,
        code: error.code || 'SYNC_ERROR',
        message: String(error.message || error).slice(0, 1000),
        at: new Date().toISOString()
      })
    ]
  ).catch(() => {});
}

export async function syncDeliveryState() {
  const results = { deployments: null, checks: null, errors: [] };

  try {
    results.deployments = await syncVercelDeployments();
  } catch (error) {
    results.errors.push({ source: 'vercel', code: error.code || 'ERROR', message: error.message });
    await recordSyncFailure('vercel', error);
  }

  try {
    results.checks = await syncGitHubChecks();
  } catch (error) {
    results.errors.push({ source: 'github-checks', code: error.code || 'ERROR', message: error.message });
    await recordSyncFailure('github-checks', error);
  }

  results.ok = results.errors.length === 0;
  return results;
}
