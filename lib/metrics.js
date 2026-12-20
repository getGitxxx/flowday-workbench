import { query } from './db.js';
import { shanghaiDate, formatMinutes } from './day.js';

const APP_URL = process.env.APP_URL
  || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : 'https://flowday-workbench.vercel.app');

export function metricRange(daysInput) {
  const allowed = new Set([7, 30, 90]);
  const days = allowed.has(Number(daysInput)) ? Number(daysInput) : 30;
  const endDate = shanghaiDate();
  const start = new Date(`${endDate}T00:00:00+08:00`);
  start.setDate(start.getDate() - (days - 1));
  const startDate = shanghaiDate(start);
  const end = new Date(`${endDate}T24:00:00+08:00`);
  return { days, startDate, endDate, start: start.toISOString(), end: end.toISOString() };
}

function taskUrl(id) {
  return `${APP_URL}/?task=${encodeURIComponent(id)}`;
}

function toIso(value) {
  return value ? new Date(value).toISOString() : null;
}

async function scalar(sql, params) {
  const result = await query(sql, params);
  return Number(result.rows[0]?.value || 0);
}

export async function getMetrics(userId, daysInput) {
  const range = metricRange(daysInput);
  const params = [userId, range.start, range.end];

  const [
    completedCount,
    createdCount,
    minutes,
    prCount,
    deploymentCount,
    deploymentReady,
    checkTotal,
    checkFailed,
    avgCycleHours,
    completedRows,
    timeRows,
    prRows,
    deploymentRows,
    checkRows,
    dailyCompleted,
    dailyMinutes,
    dailyDeployments
  ] = await Promise.all([
    scalar(
      `SELECT count(*)::int AS value FROM tasks
        WHERE user_id=$1 AND deleted_at IS NULL
          AND completed_at >= $2 AND completed_at < $3`,
      params
    ),
    scalar(
      `SELECT count(*)::int AS value FROM tasks
        WHERE user_id=$1 AND deleted_at IS NULL
          AND created_at >= $2 AND created_at < $3`,
      params
    ),
    scalar(
      `SELECT COALESCE(SUM(duration_minutes),0)::int AS value FROM time_entries
        WHERE user_id=$1 AND started_at >= $2 AND started_at < $3 AND ended_at IS NOT NULL`,
      params
    ),
    scalar(
      `SELECT count(*)::int AS value FROM external_objects
        WHERE user_id=$1 AND object_type='pull_request'
          AND COALESCE(external_updated_at, last_synced_at) >= $2
          AND COALESCE(external_updated_at, last_synced_at) < $3`,
      params
    ),
    scalar(
      `SELECT count(*)::int AS value FROM deployments d
        JOIN external_objects eo ON eo.id=d.external_object_id
       WHERE eo.user_id=$1
         AND d.created_at_external >= $2 AND d.created_at_external < $3`,
      params
    ),
    scalar(
      `SELECT count(*)::int AS value FROM deployments d
        JOIN external_objects eo ON eo.id=d.external_object_id
       WHERE eo.user_id=$1 AND d.state='READY' AND d.environment='production'
         AND d.created_at_external >= $2 AND d.created_at_external < $3`,
      params
    ),
    scalar(
      `SELECT count(*)::int AS value FROM ci_checks c
        JOIN external_objects eo ON eo.id=c.external_object_id
       WHERE eo.user_id=$1 AND c.completed_at >= $2 AND c.completed_at < $3`,
      params
    ),
    scalar(
      `SELECT count(*)::int AS value FROM ci_checks c
        JOIN external_objects eo ON eo.id=c.external_object_id
       WHERE eo.user_id=$1
         AND c.conclusion IN ('failure','timed_out','action_required','cancelled','error')
         AND c.completed_at >= $2 AND c.completed_at < $3`,
      params
    ),
    scalar(
      `SELECT COALESCE(AVG(EXTRACT(EPOCH FROM (completed_at - created_at)) / 3600),0)::float AS value
        FROM tasks
       WHERE user_id=$1 AND deleted_at IS NULL
         AND completed_at >= $2 AND completed_at < $3`,
      params
    ),
    query(
      `SELECT id,title,status,completed_at,created_at FROM tasks
        WHERE user_id=$1 AND deleted_at IS NULL
          AND completed_at >= $2 AND completed_at < $3
        ORDER BY completed_at DESC LIMIT 50`,
      params
    ),
    query(
      `SELECT te.id,te.task_id,t.title AS task_title,te.duration_minutes,te.note,te.started_at,te.source
         FROM time_entries te JOIN tasks t ON t.id=te.task_id
        WHERE te.user_id=$1 AND te.started_at >= $2 AND te.started_at < $3 AND te.ended_at IS NOT NULL
        ORDER BY te.started_at DESC LIMIT 50`,
      params
    ),
    query(
      `SELECT id,title,state,url,repo_full_name,number,external_updated_at
         FROM external_objects
        WHERE user_id=$1 AND object_type='pull_request'
          AND COALESCE(external_updated_at,last_synced_at) >= $2
          AND COALESCE(external_updated_at,last_synced_at) < $3
        ORDER BY COALESCE(external_updated_at,last_synced_at) DESC LIMIT 50`,
      params
    ),
    query(
      `SELECT d.deployment_id,d.environment,d.state,d.url,d.inspector_url,d.commit_sha,
              d.created_at_external,d.ready_at,t.id AS task_id,t.title AS task_title
         FROM deployments d
         JOIN external_objects eo ON eo.id=d.external_object_id
         LEFT JOIN task_external_links tel ON tel.external_object_id=eo.id
         LEFT JOIN tasks t ON t.id=tel.task_id
        WHERE eo.user_id=$1
          AND d.created_at_external >= $2 AND d.created_at_external < $3
        ORDER BY d.created_at_external DESC LIMIT 50`,
      params
    ),
    query(
      `SELECT c.check_name,c.status,c.conclusion,c.details_url,c.completed_at,
              eo.repo_full_name
         FROM ci_checks c
         JOIN external_objects eo ON eo.id=c.external_object_id
        WHERE eo.user_id=$1 AND c.completed_at >= $2 AND c.completed_at < $3
        ORDER BY c.completed_at DESC LIMIT 50`,
      params
    ),
    query(
      `SELECT (completed_at AT TIME ZONE 'Asia/Shanghai')::date AS day, count(*)::int AS count
         FROM tasks WHERE user_id=$1 AND deleted_at IS NULL
          AND completed_at >= $2 AND completed_at < $3
        GROUP BY day ORDER BY day`,
      params
    ),
    query(
      `SELECT (started_at AT TIME ZONE 'Asia/Shanghai')::date AS day,
              COALESCE(SUM(duration_minutes),0)::int AS minutes
         FROM time_entries WHERE user_id=$1
          AND started_at >= $2 AND started_at < $3 AND ended_at IS NOT NULL
        GROUP BY day ORDER BY day`,
      params
    ),
    query(
      `SELECT (d.created_at_external AT TIME ZONE 'Asia/Shanghai')::date AS day, count(*)::int AS count
         FROM deployments d JOIN external_objects eo ON eo.id=d.external_object_id
        WHERE eo.user_id=$1
          AND d.created_at_external >= $2 AND d.created_at_external < $3
        GROUP BY day ORDER BY day`,
      params
    )
  ]);

  const metrics = {
    completedTasks: completedCount,
    createdTasks: createdCount,
    loggedMinutes: minutes,
    loggedTimeLabel: formatMinutes(minutes),
    pullRequests: prCount,
    deployments: deploymentCount,
    productionReady: deploymentReady,
    checksTotal: checkTotal,
    checksFailed: checkFailed,
    checkSuccessRate: checkTotal ? Math.round(((checkTotal - checkFailed) / checkTotal) * 1000) / 10 : null,
    avgCycleHours: Math.round(avgCycleHours * 10) / 10
  };

  const drilldown = {
    completed: completedRows.rows.map((row) => ({
      id: row.id,
      title: row.title,
      meta: `完成于 ${new Date(row.completed_at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}`,
      url: taskUrl(row.id),
      internal: true
    })),
    time: timeRows.rows.map((row) => ({
      id: row.id,
      title: row.task_title,
      meta: `${formatMinutes(row.duration_minutes)} · ${row.note || (row.source === 'timer' ? '计时器记录' : '手工记录')}`,
      url: taskUrl(row.task_id),
      internal: true
    })),
    pullRequests: prRows.rows.map((row) => ({
      id: row.id,
      title: `#${row.number} ${row.title}`,
      meta: `${row.repo_full_name} · ${row.state}`,
      url: row.url
    })),
    deployments: deploymentRows.rows.map((row) => ({
      id: row.deployment_id,
      title: `${row.environment} · ${row.state}${row.commit_sha ? ` · ${row.commit_sha.slice(0, 7)}` : ''}`,
      meta: row.task_title ? `关联任务：${row.task_title}` : '未关联任务',
      url: row.url || row.inspector_url || (row.task_id ? taskUrl(row.task_id) : null)
    })),
    checks: checkRows.rows.map((row) => ({
      id: `${row.check_name}-${row.completed_at}`,
      title: `${row.check_name} · ${row.conclusion || row.status}`,
      meta: row.repo_full_name,
      url: row.details_url
    }))
  };

  const days = [];
  const cursor = new Date(`${range.startDate}T12:00:00+08:00`);
  const completedMap = new Map(dailyCompleted.rows.map((r) => [String(r.day).slice(0, 10), Number(r.count)]));
  const minutesMap = new Map(dailyMinutes.rows.map((r) => [String(r.day).slice(0, 10), Number(r.minutes)]));
  const deploymentMap = new Map(dailyDeployments.rows.map((r) => [String(r.day).slice(0, 10), Number(r.count)]));

  for (let i = 0; i < range.days; i += 1) {
    const day = shanghaiDate(cursor);
    days.push({
      date: day,
      completed: completedMap.get(day) || 0,
      minutes: minutesMap.get(day) || 0,
      deployments: deploymentMap.get(day) || 0
    });
    cursor.setDate(cursor.getDate() + 1);
  }

  return { range, metrics, drilldown, trend: days, generatedAt: new Date().toISOString() };
}

const DRILL_SQL = {
  completed: `
    SELECT id,title,completed_at AS occurred_at FROM tasks
     WHERE user_id=$1 AND deleted_at IS NULL
       AND completed_at >= $2 AND completed_at < $3 ORDER BY completed_at DESC`,
  time: `
    SELECT te.id,t.title,te.duration_minutes AS value,te.note,te.started_at AS occurred_at,te.task_id
      FROM time_entries te JOIN tasks t ON t.id=te.task_id
     WHERE te.user_id=$1 AND te.started_at >= $2 AND te.started_at < $3 AND te.ended_at IS NOT NULL
     ORDER BY te.started_at DESC`,
  pullRequests: `
    SELECT id,title,url,repo_full_name,number,state,COALESCE(external_updated_at,last_synced_at) AS occurred_at
      FROM external_objects
     WHERE user_id=$1 AND object_type='pull_request'
       AND COALESCE(external_updated_at,last_synced_at) >= $2
       AND COALESCE(external_updated_at,last_synced_at) < $3
     ORDER BY occurred_at DESC`,
  deployments: `
    SELECT d.deployment_id AS id,d.environment,d.state,d.url,d.commit_sha,d.created_at_external AS occurred_at
      FROM deployments d JOIN external_objects eo ON eo.id=d.external_object_id
     WHERE eo.user_id=$1 AND d.created_at_external >= $2 AND d.created_at_external < $3
     ORDER BY occurred_at DESC`,
  checks: `
    SELECT c.check_name AS title,c.conclusion,c.details_url AS url,c.completed_at AS occurred_at
      FROM ci_checks c JOIN external_objects eo ON eo.id=c.external_object_id
     WHERE eo.user_id=$1 AND c.completed_at >= $2 AND c.completed_at < $3
     ORDER BY occurred_at DESC`
};

export async function getDrilldown(userId, type, daysInput) {
  if (!DRILL_SQL[type]) throw Object.assign(new Error('不支持的指标类型'), { statusCode: 400, code: 'INVALID_METRIC' });
  const range = metricRange(daysInput);
  const result = await query(DRILL_SQL[type], [userId, range.start, range.end]);
  return { type, range, rows: result.rows, taskUrl };
}

export async function saveSnapshot(userId, data) {
  await query(
    `INSERT INTO metric_snapshots (user_id, period_start, period_end, metrics)
     VALUES ($1,$2::date,$3::date,$4::jsonb)
     ON CONFLICT (user_id, period_start, period_end)
     DO UPDATE SET metrics=EXCLUDED.metrics, created_at=now()`,
    [userId, data.range.startDate, data.range.endDate, JSON.stringify(data.metrics)]
  );
}
