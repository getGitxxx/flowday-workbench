import { query } from './db.js';
import { dayBounds, formatMinutes, periodBounds, shanghaiDate } from './day.js';

const APP_URL = process.env.APP_URL
  || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : 'https://flowday-workbench.vercel.app');

const STATUS_LABELS = { todo: '待办', doing: '进行中', done: '已完成' };

function escapeMd(text) {
  return String(text ?? '').replaceAll('[', '［').replaceAll(']', '］').replaceAll('\n', ' ').trim();
}

function taskLink(id, title) {
  return `[${escapeMd(title || '未命名任务')}](${APP_URL}/?task=${encodeURIComponent(id)})`;
}

function externalLink(url, label) {
  if (!url) return escapeMd(label);
  return `[${escapeMd(label)}](${url})`;
}

function dayLabel(date) {
  const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const d = new Date(`${date}T12:00:00+08:00`);
  return `${date}（${weekdays[d.getDay()]}）`;
}

async function loadPlan(userId, date) {
  const result = await query(
    `SELECT * FROM daily_plans WHERE user_id=$1 AND plan_date=$2::date`,
    [userId, date]
  );
  return result.rows[0] || { focus_task_ids: [], blocked: '', tomorrow: '', notes: '' };
}

async function loadTasksByIds(userId, ids) {
  if (!ids?.length) return new Map();
  const result = await query(
    `SELECT id,title,status,priority,tags,due_date,markdown FROM tasks
      WHERE user_id=$1 AND id = ANY($2::text[])`,
    [userId, ids]
  );
  return new Map(result.rows.map((row) => [row.id, row]));
}

async function loadTimeEntries(userId, start, end) {
  const result = await query(
    `SELECT te.*, t.title AS task_title
       FROM time_entries te
       JOIN tasks t ON t.id=te.task_id
      WHERE te.user_id=$1 AND te.started_at >= $2 AND te.started_at < $3
        AND te.ended_at IS NOT NULL
      ORDER BY te.started_at ASC`,
    [userId, start, end]
  );
  return result.rows;
}

async function loadCompletedTasks(userId, start, end) {
  const result = await query(
    `SELECT id,title,status,completed_at FROM tasks
      WHERE user_id=$1 AND deleted_at IS NULL
        AND completed_at >= $2 AND completed_at < $3
      ORDER BY completed_at DESC`,
    [userId, start, end]
  );
  return result.rows;
}

async function loadTaskEvents(userId, start, end) {
  const result = await query(
    `SELECT te.event_type, te.payload, te.created_at, t.id AS task_id, t.title AS task_title
       FROM task_events te
       JOIN tasks t ON t.id=te.task_id
      WHERE te.user_id=$1
        AND te.created_at >= $2 AND te.created_at < $3
        AND te.event_type IN ('created','external_update','inbox_appended','deleted')
      ORDER BY te.created_at DESC
      LIMIT 40`,
    [userId, start, end]
  );
  return result.rows;
}

async function loadDeliveryObjects(userId, start, end) {
  const result = await query(
    `SELECT eo.id, eo.object_type, eo.title, eo.state, eo.url, eo.repo_full_name,
            eo.number, eo.external_updated_at AS occurred_at,
            array_agg(t.id) FILTER (WHERE t.id IS NOT NULL) AS task_ids,
            array_agg(t.title) FILTER (WHERE t.title IS NOT NULL) AS task_titles
       FROM external_objects eo
       JOIN task_external_links tel ON tel.external_object_id = eo.id
       JOIN tasks t ON t.id = tel.task_id AND t.user_id = eo.user_id AND t.deleted_at IS NULL
      WHERE eo.user_id = $1
        AND eo.provider = 'github'
        AND eo.object_type IN ('issue','pull_request')
        AND COALESCE(eo.external_updated_at, eo.last_synced_at) >= $2
        AND COALESCE(eo.external_updated_at, eo.last_synced_at) < $3
      GROUP BY eo.id
      ORDER BY occurred_at DESC
      LIMIT 30`,
    [userId, start, end]
  );
  return result.rows;
}

async function loadDeployments(userId, start, end) {
  const result = await query(
    `SELECT d.deployment_id AS id, d.environment, d.state AS deployment_state,
            d.url AS deployment_url, d.inspector_url, d.commit_sha,
            d.created_at_external AS occurred_at,
            array_agg(t.id) FILTER (WHERE t.id IS NOT NULL) AS task_ids,
            array_agg(t.title) FILTER (WHERE t.title IS NOT NULL) AS task_titles
       FROM deployments d
       JOIN external_objects eo ON eo.id = d.external_object_id AND eo.user_id = $1
       LEFT JOIN task_external_links tel ON tel.external_object_id = eo.id
       LEFT JOIN tasks t ON t.id = tel.task_id AND t.user_id = $1 AND t.deleted_at IS NULL
      WHERE d.created_at_external >= $2 AND d.created_at_external < $3
      GROUP BY d.id
      ORDER BY d.created_at_external DESC
      LIMIT 30`,
    [userId, start, end]
  );
  return result.rows;
}

async function loadChecks(userId, start, end) {
  const result = await query(
    `SELECT c.id, c.check_name, c.status AS check_status, c.conclusion,
            c.details_url, c.completed_at AS occurred_at,
            array_agg(t.id) FILTER (WHERE t.id IS NOT NULL) AS task_ids,
            array_agg(t.title) FILTER (WHERE t.title IS NOT NULL) AS task_titles
       FROM ci_checks c
       JOIN external_objects eo ON eo.id = c.external_object_id AND eo.user_id = $1
       LEFT JOIN task_external_links tel ON tel.external_object_id = eo.id
       LEFT JOIN tasks t ON t.id = tel.task_id AND t.user_id = $1 AND t.deleted_at IS NULL
      WHERE c.completed_at >= $2 AND c.completed_at < $3
      GROUP BY c.id
      ORDER BY c.completed_at DESC
      LIMIT 40`,
    [userId, start, end]
  );
  return result.rows;
}

async function loadDeliveries(userId, start, end) {
  const [objects, deployments, checks] = await Promise.all([
    loadDeliveryObjects(userId, start, end),
    loadDeployments(userId, start, end),
    loadChecks(userId, start, end)
  ]);
  return { objects, deployments, checks };
}

function primaryTask(row) {
  const taskId = Array.isArray(row.task_ids) ? row.task_ids[0] : null;
  const taskTitle = Array.isArray(row.task_titles) ? row.task_titles[0] : '';
  return { taskId, taskTitle };
}

export async function generateDailyReport(userId, dateInput) {
  const { date, start, end } = dayBounds(dateInput);
  const [plan, entries, completed, events, deliveries] = await Promise.all([
    loadPlan(userId, date),
    loadTimeEntries(userId, start, end),
    loadCompletedTasks(userId, start, end),
    loadTaskEvents(userId, start, end),
    loadDeliveries(userId, start, end)
  ]);

  const focusIds = Array.isArray(plan.focus_task_ids) ? plan.focus_task_ids : [];
  const taskMap = await loadTasksByIds(userId, [...new Set([...focusIds, ...entries.map((e) => e.task_id)])]);
  const totalMinutes = entries.reduce((sum, entry) => sum + Number(entry.duration_minutes || 0), 0);

  const timeByTask = new Map();
  for (const entry of entries) {
    const current = timeByTask.get(entry.task_id) || { title: entry.task_title, minutes: 0, notes: [] };
    current.minutes += Number(entry.duration_minutes || 0);
    if (entry.note?.trim()) current.notes.push(entry.note.trim());
    timeByTask.set(entry.task_id, current);
  }

  const lines = [];
  lines.push(`# Flowday 日报 · ${dayLabel(date)}`);
  lines.push('');
  lines.push(`> 由 Flowday 根据任务、工时、GitHub、CI 与部署记录聚合；所有任务和交付条目均可点击溯源。`);
  lines.push('');

  lines.push('## 今日重点');
  if (focusIds.length) {
    focusIds.forEach((id, index) => {
      const task = taskMap.get(id);
      const status = task ? STATUS_LABELS[task.status] || task.status : '任务已删除';
      lines.push(`${index + 1}. ${taskLink(id, task?.title || '未知任务')} · ${status}`);
    });
  } else {
    lines.push('- 未设置今日重点。可在“计划/工时”中选择最多 5 个重点任务。');
  }
  lines.push('');

  lines.push('## 时间投入');
  if (timeByTask.size) {
    lines.push(`今日记录总工时：**${formatMinutes(totalMinutes)}**。`);
    for (const [taskId, item] of timeByTask) {
      const notes = [...new Set(item.notes)].map(escapeMd).join('；');
      lines.push(`- ${taskLink(taskId, item.title)} — **${formatMinutes(item.minutes)}**${notes ? `；${notes}` : ''}`);
    }
  } else {
    lines.push('- 今日暂无工时记录。');
  }
  lines.push('');

  lines.push('## 进展与完成');
  const progress = [];
  for (const task of completed) {
    progress.push(`- ✅ 完成 ${taskLink(task.id, task.title)}（${new Date(task.completed_at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}）`);
  }
  for (const [taskId, item] of timeByTask) {
    if (!completed.some((task) => task.id === taskId)) {
      const task = taskMap.get(taskId);
      progress.push(`- 🔄 推进 ${taskLink(taskId, item.title)}${task ? `（当前：${STATUS_LABELS[task.status] || task.status}）` : ''}`);
    }
  }
  for (const event of events.filter((e) => e.event_type === 'external_update').slice(0, 8)) {
    const action = event.payload?.action || event.payload?.event || '更新';
    progress.push(`- 🔗 ${escapeMd(event.payload?.provider || 'GitHub')} ${escapeMd(action)}：${taskLink(event.task_id, event.task_title)}`);
  }
  if (progress.length) lines.push(...[...new Set(progress)].slice(0, 20));
  else lines.push('- 今日暂无已完成或工时推进记录。');
  lines.push('');

  const { objects, deployments, checks } = deliveries;
  // Keep generated_data counts aligned with the bounded lists rendered below.
  const prs = objects.filter((row) => row.object_type === 'pull_request').slice(0, 10);
  const issues = objects.filter((row) => row.object_type === 'issue').slice(0, 6);
  const visibleChecks = checks.slice(0, 12);
  const visibleDeployments = deployments.slice(0, 10);

  lines.push('## 代码与交付');
  if (prs.length) {
    for (const pr of prs.slice(0, 10)) {
      const label = `PR #${pr.number || ''} ${pr.title || ''}`.trim();
      const task = primaryTask(pr);
      lines.push(`- ${externalLink(pr.url, label)} · ${escapeMd(pr.repo_full_name || '')} · ${escapeMd(pr.state || 'unknown')}${task.taskId ? ` · 关联 ${taskLink(task.taskId, task.taskTitle)}` : ''}`);
    }
  }
  if (issues.length) {
    for (const issue of issues.slice(0, 6)) {
      const label = `Issue #${issue.number || ''} ${issue.title || ''}`.trim();
      const task = primaryTask(issue);
      lines.push(`- ${externalLink(issue.url, label)} · ${escapeMd(issue.state || 'unknown')}${task.taskId ? ` · 关联 ${taskLink(task.taskId, task.taskTitle)}` : ''}`);
    }
  }
  if (visibleChecks.length) {
    const seen = new Set();
    for (const check of visibleChecks) {
      const key = `${check.id}-${check.conclusion || check.check_status}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const state = check.conclusion || check.check_status || 'unknown';
      const task = primaryTask(check);
      lines.push(`- CI **${escapeMd(state)}** · ${externalLink(check.details_url, check.check_name)}${task.taskId ? ` · 关联 ${taskLink(task.taskId, task.taskTitle)}` : ''}`);
    }
  }
  if (visibleDeployments.length) {
    const seen = new Set();
    for (const deployment of visibleDeployments) {
      const key = deployment.id;
      if (seen.has(key)) continue;
      seen.add(key);
      const url = deployment.deployment_url || deployment.inspector_url;
      const task = primaryTask(deployment);
      lines.push(`- 部署 **${escapeMd(deployment.environment || '')} / ${escapeMd(deployment.deployment_state || 'unknown')}** · ${externalLink(url, deployment.commit_sha ? deployment.commit_sha.slice(0, 7) : '查看部署')}${task.taskId ? ` · 关联 ${taskLink(task.taskId, task.taskTitle)}` : ''}`);
    }
  }
  if (!prs.length && !issues.length && !visibleChecks.length && !visibleDeployments.length) {
    lines.push('- 暂无关联的 Issue、PR、CI 或部署记录。');
  }
  lines.push('');

  lines.push('## 阻塞与风险');
  const blockers = [];
  if (plan.blocked?.trim()) blockers.push(escapeMd(plan.blocked.trim()));
  const failedChecks = visibleChecks.filter((c) => ['failure', 'error', 'timed_out', 'cancelled'].includes(c.conclusion));
  for (const check of failedChecks.slice(0, 5)) {
    const task = primaryTask(check);
    blockers.push(`CI 失败：${externalLink(check.details_url, check.check_name)}${task.taskId ? `（${taskLink(task.taskId, task.taskTitle)}）` : ''}`);
  }
  const failedDeploys = visibleDeployments.filter((d) => ['ERROR', 'CANCELED'].includes(d.deployment_state));
  for (const deployment of failedDeploys.slice(0, 5)) {
    const task = primaryTask(deployment);
    blockers.push(`部署异常：${externalLink(deployment.deployment_url || deployment.inspector_url, deployment.environment || 'Vercel')}${task.taskId ? `（${taskLink(task.taskId, task.taskTitle)}）` : ''}`);
  }
  if (blockers.length) blockers.forEach((blocker) => lines.push(`- ${blocker}`));
  else lines.push('- 无记录在案的阻塞。');
  lines.push('');

  lines.push('## 明日计划');
  lines.push(plan.tomorrow?.trim() ? plan.tomorrow.trim().split('\n').map((line) => line.trim()).filter(Boolean).map((line) => `- ${line.replace(/^[-*]\s+/, '')}`).join('\n') : '- 待补充。');
  if (plan.notes?.trim()) {
    lines.push('');
    lines.push('## 备注');
    lines.push(plan.notes.trim());
  }
  lines.push('');
  lines.push(`---\n生成时间：${new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}（Asia/Shanghai）`);

  const data = {
    date,
    totalMinutes,
    focusTaskIds: focusIds,
    timeEntries: entries.length,
    completedTasks: completed.length,
    events: events.length,
    pullRequests: prs.length,
    issues: issues.length,
    checks: visibleChecks.length,
    deployments: visibleDeployments.length,
    taskIds: [...new Set([
      ...focusIds,
      ...entries.map((e) => e.task_id),
      ...completed.map((t) => t.id),
      ...prs.flatMap((o) => o.task_ids || []),
      ...issues.flatMap((o) => o.task_ids || []),
      ...visibleDeployments.flatMap((d) => d.task_ids || []),
      ...visibleChecks.flatMap((c) => c.task_ids || [])
    ])],
    generatedAt: new Date().toISOString()
  };

  return { contentMd: lines.join('\n'), data };
}

async function loadProjectPeriodStats(userId, start, end) {
  const result = await query(
    `WITH entry_minutes AS (
       SELECT task_id, SUM(duration_minutes)::int AS minutes
         FROM time_entries
        WHERE user_id=$1 AND started_at >= $2 AND started_at < $3
        GROUP BY task_id
     )
     SELECT p.id, p.name, p.color,
            count(t.id) FILTER (WHERE t.deleted_at IS NULL) AS task_count,
            count(t.id) FILTER (
              WHERE t.deleted_at IS NULL AND t.status='done'
                AND t.completed_at >= $2 AND t.completed_at < $3
            ) AS completed_count,
            COALESCE(SUM(em.minutes), 0)::int AS minutes
       FROM projects p
       LEFT JOIN tasks t ON t.project_id=p.id
       LEFT JOIN entry_minutes em ON em.task_id=t.id
      WHERE p.user_id=$1 AND p.archived_at IS NULL
      GROUP BY p.id
      ORDER BY minutes DESC, p.sort_index, p.created_at`,
    [userId, start, end]
  );
  return result.rows;
}

async function loadCarryoverTasks(userId, endDateInclusive) {
  const result = await query(
    `SELECT id, title, status, due_date, priority, project_id
       FROM tasks
      WHERE user_id=$1 AND deleted_at IS NULL AND archived=false
        AND status <> 'done'
        AND (due_date IS NOT NULL AND due_date <= $2::date OR status='doing')
      ORDER BY due_date NULLS LAST, sort_index
      LIMIT 30`,
    [userId, endDateInclusive]
  );
  return result.rows;
}

export async function generatePeriodReport(userId, { period = 'week', date } = {}) {
  const bounds = periodBounds(period, date);
  const label = period === 'month' ? '月报' : '周报';
  const rangeText = period === 'month'
    ? `${bounds.startDate.slice(0, 7)}（${bounds.startDate} ~ ${bounds.endDate}）`
    : `${bounds.startDate} ~ ${bounds.endDate}`;

  const [entries, completed, deliveries, projects, carryover] = await Promise.all([
    loadTimeEntries(userId, bounds.start, bounds.end),
    loadCompletedTasks(userId, bounds.start, bounds.end),
    loadDeliveries(userId, bounds.start, bounds.end),
    loadProjectPeriodStats(userId, bounds.start, bounds.end),
    loadCarryoverTasks(userId, bounds.endDate)
  ]);

  const { objects, deployments, checks } = deliveries;
  const prs = objects.filter((row) => row.object_type === 'pull_request');
  const issues = objects.filter((row) => row.object_type === 'issue');
  const totalMinutes = entries.reduce((sum, entry) => sum + Number(entry.duration_minutes || 0), 0);

  const minutesByTask = new Map();
  for (const entry of entries) {
    const current = minutesByTask.get(entry.task_id) || { title: entry.task_title, minutes: 0 };
    current.minutes += Number(entry.duration_minutes || 0);
    minutesByTask.set(entry.task_id, current);
  }

  // The report renders bounded lists. Keep generated_data counts aligned with
  // the rows actually shown, while preserving total* fields for diagnostics.
  const visibleProjects = projects.slice(0, 12);
  const visibleCompleted = completed.slice(0, 30);
  const visibleMinutes = [...minutesByTask.entries()]
    .sort((a, b) => b[1].minutes - a[1].minutes)
    .slice(0, 20);
  const visiblePrs = prs.slice(0, 20);
  const visibleIssues = issues.slice(0, 20);
  const visibleChecks = checks.slice(0, 20);
  const visibleDeployments = deployments.slice(0, 20);
  const visibleCarryover = carryover.slice(0, 20);

  const lines = [];
  lines.push(`# Flowday ${label} · ${rangeText}`);
  lines.push('');
  lines.push('> 按 Asia/Shanghai 周期聚合任务、工时与交付事实；列表中的任务和外部对象可点击溯源。');
  lines.push('');

  lines.push('## 周期概览');
  lines.push(`- 完成任务：**${visibleCompleted.length}** 项${completed.length > visibleCompleted.length ? `（共 ${completed.length}，以下展示前 ${visibleCompleted.length} 项）` : ''}`);
  lines.push(`- 记录工时：**${formatMinutes(totalMinutes)}**（${entries.length} 条工时记录）`);
  lines.push(`- PR：${visiblePrs.length} · Issue：${visibleIssues.length} · CI：${visibleChecks.length} · 部署：${visibleDeployments.length}`);
  lines.push(`- 未完成/逾期延续：${visibleCarryover.length} 项${carryover.length > visibleCarryover.length ? `（共 ${carryover.length}）` : ''}`);
  lines.push('');

  if (visibleProjects.length) {
    lines.push('## 项目投入');
    for (const project of visibleProjects) {
      lines.push(`- ${escapeMd(project.name)}：${formatMinutes(Number(project.minutes || 0))}，完成 ${project.completed_count}/${project.task_count} 项关联任务`);
    }
    if (projects.length > visibleProjects.length) {
      lines.push(`- ……另有 ${projects.length - visibleProjects.length} 个项目。`);
    }
    lines.push('');
  }

  lines.push('## 完成事项');
  if (visibleCompleted.length) {
    for (const task of visibleCompleted) {
      const at = new Date(task.completed_at).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit' });
      lines.push(`- ${at} · ${taskLink(task.id, task.title)}`);
    }
    if (completed.length > visibleCompleted.length) lines.push(`- ……另有 ${completed.length - visibleCompleted.length} 项，可在看板或指标中查看。`);
  } else {
    lines.push('- 本周期暂无完成任务记录。');
  }
  lines.push('');

  lines.push('## 工时分布');
  if (visibleMinutes.length) {
    for (const [taskId, item] of visibleMinutes) {
      lines.push(`- ${taskLink(taskId, item.title)} — **${formatMinutes(item.minutes)}**`);
    }
  } else {
    lines.push('- 本周期暂无工时记录。');
  }
  lines.push('');

  lines.push('## 代码与交付');
  if (visiblePrs.length) {
    lines.push('### Pull Requests');
    for (const pr of visiblePrs) {
      const task = primaryTask(pr);
      lines.push(`- ${externalLink(pr.url, pr.title || `#${pr.number}`)} · ${escapeMd(pr.state || 'unknown')}${task.taskId ? ` · ${taskLink(task.taskId, task.taskTitle)}` : ''}`);
    }
    if (prs.length > visiblePrs.length) lines.push(`- ……另有 ${prs.length - visiblePrs.length} 个 PR。`);
  }
  if (visibleIssues.length) {
    lines.push('### Issues');
    for (const issue of visibleIssues) {
      const task = primaryTask(issue);
      lines.push(`- ${externalLink(issue.url, issue.title || `#${issue.number}`)} · ${escapeMd(issue.state || 'unknown')}${task.taskId ? ` · ${taskLink(task.taskId, task.taskTitle)}` : ''}`);
    }
    if (issues.length > visibleIssues.length) lines.push(`- ……另有 ${issues.length - visibleIssues.length} 个 Issue。`);
  }
  if (visibleChecks.length) {
    lines.push('### CI');
    for (const check of visibleChecks) {
      const task = primaryTask(check);
      const state = check.conclusion || check.check_status || 'unknown';
      lines.push(`- **${escapeMd(state)}** · ${externalLink(check.details_url, check.check_name)}${task.taskId ? ` · ${taskLink(task.taskId, task.taskTitle)}` : ''}`);
    }
    if (checks.length > visibleChecks.length) lines.push(`- ……另有 ${checks.length - visibleChecks.length} 条 CI 记录。`);
  }
  if (visibleDeployments.length) {
    lines.push('### 部署');
    for (const deployment of visibleDeployments) {
      const task = primaryTask(deployment);
      const url = deployment.deployment_url || deployment.inspector_url;
      lines.push(`- **${escapeMd(deployment.environment || '')} / ${escapeMd(deployment.deployment_state || 'unknown')}** · ${externalLink(url, deployment.commit_sha ? deployment.commit_sha.slice(0, 7) : '查看部署')}${task.taskId ? ` · ${taskLink(task.taskId, task.taskTitle)}` : ''}`);
    }
    if (deployments.length > visibleDeployments.length) lines.push(`- ……另有 ${deployments.length - visibleDeployments.length} 次部署。`);
  }
  if (!visiblePrs.length && !visibleIssues.length && !visibleChecks.length && !visibleDeployments.length) {
    lines.push('- 本周期没有关联的 Issue、PR、CI 或部署记录。');
  }
  lines.push('');

  lines.push(period === 'month' ? '## 下月延续' : '## 下周延续');
  if (visibleCarryover.length) {
    for (const task of visibleCarryover) {
      const due = task.due_date ? ` · 截止 ${String(task.due_date).slice(0, 10)}` : '';
      lines.push(`- ${taskLink(task.id, task.title)}（${STATUS_LABELS[task.status] || task.status}${due}）`);
    }
    if (carryover.length > visibleCarryover.length) lines.push(`- ……另有 ${carryover.length - visibleCarryover.length} 项。`);
  } else {
    lines.push('- 没有逾期或进行中的延续任务。');
  }
  lines.push('');
  lines.push(`---\n生成时间：${new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}（Asia/Shanghai）`);

  const taskIds = [...new Set([
    ...completed.map((task) => task.id),
    ...entries.map((entry) => entry.task_id),
    ...carryover.map((task) => task.id),
    ...prs.flatMap((row) => row.task_ids || []),
    ...issues.flatMap((row) => row.task_ids || []),
    ...checks.flatMap((row) => row.task_ids || []),
    ...deployments.flatMap((row) => row.task_ids || [])
  ])];

  const data = {
    period,
    periodStart: bounds.startDate,
    periodEnd: bounds.endDate,
    totalMinutes,
    timeEntries: entries.length,
    completedTasks: visibleCompleted.length,
    totalCompletedTasks: completed.length,
    pullRequests: visiblePrs.length,
    totalPullRequests: prs.length,
    issues: visibleIssues.length,
    totalIssues: issues.length,
    checks: visibleChecks.length,
    totalChecks: checks.length,
    deployments: visibleDeployments.length,
    totalDeployments: deployments.length,
    carryoverTasks: visibleCarryover.length,
    totalCarryoverTasks: carryover.length,
    projectIds: visibleProjects.map((project) => project.id),
    taskIds,
    generatedAt: new Date().toISOString()
  };

  return { contentMd: lines.join('\n'), data };
}

export async function upsertGeneratedPeriodReport(userId, period, periodStart, periodEnd, generated, { force = false } = {}) {
  if (force) {
    const result = await query(
      `INSERT INTO period_reports (user_id, period_type, period_start, period_end, content_md, generated_data, edited)
       VALUES ($1,$2,$3::date,$4::date,$5,$6::jsonb,false)
       ON CONFLICT (user_id, period_type, period_start) DO UPDATE SET
         period_end=EXCLUDED.period_end,
         content_md=EXCLUDED.content_md,
         generated_data=EXCLUDED.generated_data,
         edited=false,
         updated_at=now()
       RETURNING *`,
      [userId, period, periodStart, periodEnd, generated.contentMd, JSON.stringify(generated.data)]
    );
    return { report: result.rows[0], preserved: false };
  }

  const result = await query(
    `INSERT INTO period_reports (user_id, period_type, period_start, period_end, content_md, generated_data, edited)
     VALUES ($1,$2,$3::date,$4::date,$5,$6::jsonb,false)
     ON CONFLICT (user_id, period_type, period_start) DO UPDATE SET
       period_end=EXCLUDED.period_end,
       content_md=EXCLUDED.content_md,
       generated_data=EXCLUDED.generated_data,
       updated_at=now()
     WHERE period_reports.edited = false
     RETURNING *`,
    [userId, period, periodStart, periodEnd, generated.contentMd, JSON.stringify(generated.data)]
  );

  if (result.rowCount > 0) return { report: result.rows[0], preserved: false };

  const existing = await query(
    `SELECT * FROM period_reports
      WHERE user_id=$1 AND period_type=$2 AND period_start=$3::date`,
    [userId, period, periodStart]
  );
  return { report: existing.rows[0], preserved: true };
}

export function normalizePeriodReport(row) {
  if (!row) return null;
  const dateOnly = (value) => (value instanceof Date ? shanghaiDate(value) : String(value).slice(0, 10));
  return {
    period: row.period_type,
    periodStart: dateOnly(row.period_start),
    periodEnd: dateOnly(row.period_end),
    contentMd: row.content_md,
    generatedData: row.generated_data,
    edited: row.edited,
    updatedAt: row.updated_at,
    createdAt: row.created_at
  };
}

export async function upsertGeneratedReport(userId, date, generated, { force = false } = {}) {
  if (force) {
    const result = await query(
      `INSERT INTO daily_reports (user_id, report_date, content_md, generated_data, edited)
       VALUES ($1,$2::date,$3,$4::jsonb,false)
       ON CONFLICT (user_id, report_date) DO UPDATE SET
         content_md=EXCLUDED.content_md,
         generated_data=EXCLUDED.generated_data,
         edited=false,
         updated_at=now()
       RETURNING *`,
      [userId, date, generated.contentMd, JSON.stringify(generated.data)]
    );
    return { report: result.rows[0], preserved: false };
  }

  const result = await query(
    `INSERT INTO daily_reports (user_id, report_date, content_md, generated_data, edited)
     VALUES ($1,$2::date,$3,$4::jsonb,false)
     ON CONFLICT (user_id, report_date) DO UPDATE SET
       content_md=EXCLUDED.content_md,
       generated_data=EXCLUDED.generated_data,
       updated_at=now()
     WHERE daily_reports.edited = false
     RETURNING *`,
    [userId, date, generated.contentMd, JSON.stringify(generated.data)]
  );

  if (result.rowCount > 0) return { report: result.rows[0], preserved: false };

  const existing = await query(
    `SELECT * FROM daily_reports WHERE user_id=$1 AND report_date=$2::date`,
    [userId, date]
  );
  return { report: existing.rows[0], preserved: true };
}

export function normalizeReport(row) {
  if (!row) return null;
  return {
    date: typeof row.report_date === 'string' ? row.report_date.slice(0, 10) : row.report_date,
    contentMd: row.content_md,
    generatedData: row.generated_data,
    edited: row.edited,
    updatedAt: row.updated_at,
    createdAt: row.created_at
  };
}
