import { requireUser } from '../../../lib/auth.js';
import { sendJson, sendError, readJsonBody, asyncHandler } from '../../../lib/http.js';
import { withTransaction, query } from '../../../lib/db.js';
import { normalizeIncomingTask, syncTasks } from '../../../lib/tasks-repository.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function dateOrNow(value) {
  const date = value ? new Date(value) : new Date();
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

export default asyncHandler(async function fullImport(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 POST。');
  }

  const body = await readJsonBody(req, { limitBytes: 4_000_000 });
  const payload = body?.data && typeof body.data === 'object' ? body.data : body;
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.tasks)) {
    return sendError(res, 400, 'INVALID_EXPORT', '导出文件缺少 tasks 数组或 data 包装。');
  }

  const mode = body.mode === 'replace' ? 'replace' : 'merge';
  if (mode === 'replace' && body.confirm !== true) {
    return sendError(res, 400, 'CONFIRM_REQUIRED', '替换模式需要 confirm=true。');
  }

  const tasks = payload.tasks;
  if (tasks.length > 3000) return sendError(res, 400, 'TOO_MANY_TASKS', '单次最多导入 3000 个任务。');

  const normalizedTasks = [];
  const taskIds = new Set();
  for (const [index, raw] of tasks.entries()) {
    const task = normalizeIncomingTask({
      ...raw,
      updatedAt: raw.updated_at || raw.updatedAt || raw.client_updated_at,
      createdAt: raw.created_at || raw.createdAt,
      dueDate: raw.due_date ?? raw.dueDate,
      completedAt: raw.completed_at ?? raw.completedAt,
      archivedAt: raw.archived_at ?? raw.archivedAt,
      timeSpentMinutes: raw.time_spent_minutes ?? raw.timeSpentMinutes,
      recurrenceRule: raw.recurrence_rule ?? raw.recurrenceRule
    }, index);

    if (!task) return sendError(res, 400, 'INVALID_TASK', `第 ${index + 1} 个任务缺少合法 id/title。`);
    if (taskIds.has(task.id)) return sendError(res, 400, 'DUPLICATE_TASK_ID', `任务 ID 重复：${task.id}`);
    taskIds.add(task.id);
    normalizedTasks.push(task);
  }

  const timeEntries = asArray(payload.timeEntries);
  const views = asArray(payload.savedViews);
  const plans = asArray(payload.dailyPlans);
  const reports = asArray(payload.dailyReports);
  const externalObjects = asArray(payload.externalObjects);
  const links = asArray(payload.taskExternalLinks);
  const attachments = asArray(payload.attachments);
  const inboxEvents = asArray(payload.inboxEvents);
  const metrics = asArray(payload.metricSnapshots);

  for (const [index, entry] of timeEntries.entries()) {
    if (!entry.id || !taskIds.has(entry.task_id)) {
      return sendError(res, 400, 'INVALID_TIME_ENTRY', `第 ${index + 1} 条工时引用了不存在的任务。`);
    }
    const minutes = Number(entry.duration_minutes);
    if (!Number.isFinite(minutes) || minutes < 0 || minutes > 100000) {
      return sendError(res, 400, 'INVALID_TIME_ENTRY', `第 ${index + 1} 条工时分钟数不合法。`);
    }
  }

  for (const [index, link] of links.entries()) {
    if (!taskIds.has(link.task_id) || !link.external_object_id) {
      return sendError(res, 400, 'INVALID_LINK', `第 ${index + 1} 条外部关联缺少任务或对象映射。`);
    }
  }

  for (const [index, view] of views.entries()) {
    if (!view.id || !UUID_RE.test(view.id)) {
      return sendError(res, 400, 'INVALID_VIEW', `第 ${index + 1} 个视图 ID 不合法。`);
    }
  }

  const result = await withTransaction(async (client) => {
    const counts = {
      tasks: 0, timeEntries: 0, views: 0, plans: 0, reports: 0,
      externalObjects: 0, links: 0, attachments: 0, inboxEvents: 0, metrics: 0
    };

    if (mode === 'replace') {
      const tables = [
        'notifications', 'reminders', 'inbox_events', 'attachments', 'time_entries',
        'task_external_links', 'task_events', 'tasks', 'external_objects',
        'daily_reports', 'daily_plans', 'saved_views', 'metric_snapshots'
      ];
      for (const table of tables) {
        await client.query(`DELETE FROM ${table} WHERE user_id=$1`, [user.id]);
      }
    }

    const syncResult = await syncTasks(client, user, normalizedTasks, []);
    counts.tasks = syncResult.upserted;

    for (const object of externalObjects) {
      if (!object.id || !UUID_RE.test(object.id)) continue;
      await client.query(
        `INSERT INTO external_objects (
           id,user_id,provider,object_type,repo_full_name,external_id,number,title,state,url,
           commit_sha,payload,external_updated_at,last_synced_at,created_at,updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15,$16)
         ON CONFLICT (user_id,provider,object_type,external_id) DO UPDATE SET
           title=EXCLUDED.title,state=EXCLUDED.state,url=EXCLUDED.url,
           payload=EXCLUDED.payload,external_updated_at=EXCLUDED.external_updated_at,
           last_synced_at=EXCLUDED.last_synced_at`,
        [
          object.id, user.id, object.provider || 'github', object.object_type || 'issue',
          object.repo_full_name || null, String(object.external_id || object.id), object.number || null,
          object.title || '', object.state || 'unknown', object.url || null, object.commit_sha || null,
          JSON.stringify(object.payload || {}), dateOrNow(object.external_updated_at),
          dateOrNow(object.last_synced_at), dateOrNow(object.created_at), new Date()
        ]
      );
      counts.externalObjects += 1;
    }

    for (const link of links) {
      await client.query(
        `INSERT INTO task_external_links (task_id, external_object_id, relation, created_at)
         VALUES ($1,$2,$3,$4)
         ON CONFLICT (task_id, external_object_id, relation) DO NOTHING`,
        [link.task_id, link.external_object_id, link.relation || 'related', dateOrNow(link.created_at)]
      );
      counts.links += 1;
    }

    for (const entry of timeEntries) {
      if (!UUID_RE.test(entry.id)) continue;
      await client.query(
        `INSERT INTO time_entries
           (id,task_id,user_id,started_at,ended_at,duration_minutes,note,source,created_at,updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT (id) DO UPDATE SET
           task_id=EXCLUDED.task_id, started_at=EXCLUDED.started_at, ended_at=EXCLUDED.ended_at,
           duration_minutes=EXCLUDED.duration_minutes, note=EXCLUDED.note, source=EXCLUDED.source`,
        [
          entry.id, entry.task_id, user.id, dateOrNow(entry.started_at),
          entry.ended_at ? dateOrNow(entry.ended_at) : null,
          Math.round(Number(entry.duration_minutes) || 0),
          String(entry.note || ''), ['manual', 'timer'].includes(entry.source) ? entry.source : 'manual',
          dateOrNow(entry.created_at), new Date()
        ]
      );
      counts.timeEntries += 1;
    }

    for (const view of views) {
      await client.query(
        `INSERT INTO saved_views (id,user_id,name,config,is_default,sort_index,created_at,updated_at)
         VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8)
         ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name,config=EXCLUDED.config,sort_index=EXCLUDED.sort_index`,
        [
          view.id, user.id, String(view.name || '导入视图').slice(0, 100),
          JSON.stringify(view.config || {}), Boolean(view.is_default),
          Number(view.sort_index) || 0, dateOrNow(view.created_at), new Date()
        ]
      );
      counts.views += 1;
    }

    for (const plan of plans) {
      if (!plan.plan_date) continue;
      await client.query(
        `INSERT INTO daily_plans (user_id,plan_date,focus_task_ids,blocked,tomorrow,notes,created_at,updated_at)
         VALUES ($1,$2::date,$3::jsonb,$4,$5,$6,$7,$8)
         ON CONFLICT (user_id,plan_date) DO UPDATE SET
           focus_task_ids=EXCLUDED.focus_task_ids,blocked=EXCLUDED.blocked,
           tomorrow=EXCLUDED.tomorrow,notes=EXCLUDED.notes`,
        [
          user.id, String(plan.plan_date).slice(0, 10),
          JSON.stringify(asArray(plan.focus_task_ids)), String(plan.blocked || ''),
          String(plan.tomorrow || ''), String(plan.notes || ''),
          dateOrNow(plan.created_at), new Date()
        ]
      );
      counts.plans += 1;
    }

    for (const report of reports) {
      if (!report.report_date || typeof report.content_md !== 'string') continue;
      await client.query(
        `INSERT INTO daily_reports (user_id,report_date,content_md,generated_data,edited,created_at,updated_at)
         VALUES ($1,$2::date,$3,$4::jsonb,$5,$6,$7)
         ON CONFLICT (user_id,report_date) DO UPDATE SET
           content_md=EXCLUDED.content_md,generated_data=EXCLUDED.generated_data,edited=EXCLUDED.edited`,
        [
          user.id, String(report.report_date).slice(0, 10), report.content_md.slice(0, 100000),
          JSON.stringify(report.generated_data || {}), Boolean(report.edited),
          dateOrNow(report.created_at), new Date()
        ]
      );
      counts.reports += 1;
    }

    for (const attachment of attachments) {
      if (!attachment.id || !UUID_RE.test(attachment.id) || !taskIds.has(attachment.task_id)) continue;
      await client.query(
        `INSERT INTO attachments
           (id,task_id,user_id,filename,mime_type,size_bytes,storage_provider,pathname,url,created_at,deleted_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT (id) DO UPDATE SET deleted_at=EXCLUDED.deleted_at`,
        [
          attachment.id, attachment.task_id, user.id, String(attachment.filename || 'file'),
          String(attachment.mime_type || 'application/octet-stream'), Number(attachment.size_bytes) || 0,
          attachment.storage_provider || 'vercel_blob', attachment.pathname || null,
          attachment.url || null, dateOrNow(attachment.created_at),
          attachment.deleted_at ? dateOrNow(attachment.deleted_at) : null
        ]
      );
      counts.attachments += 1;
    }

    for (const event of inboxEvents) {
      if (!event.fingerprint || !event.source || !event.title) continue;
      await client.query(
        `INSERT INTO inbox_events
           (id,user_id,fingerprint,source,event_type,severity,title,summary,url,repo_full_name,
            external_object_id,task_id,occurrence_count,status,payload,first_seen_at,last_seen_at,resolved_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16,$17,$18)
         ON CONFLICT (fingerprint) DO NOTHING`,
        [
          UUID_RE.test(event.id) ? event.id : undefined, user.id, event.fingerprint,
          event.source, event.event_type || 'event', event.severity || 'info', event.title,
          event.summary || '', event.url || null, event.repo_full_name || null,
          event.external_object_id && UUID_RE.test(event.external_object_id) ? event.external_object_id : null,
          event.task_id && taskIds.has(event.task_id) ? event.task_id : null,
          Number(event.occurrence_count) || 1, event.status || 'unread',
          JSON.stringify(event.payload || {}), dateOrNow(event.first_seen_at),
          dateOrNow(event.last_seen_at), event.resolved_at ? dateOrNow(event.resolved_at) : null
        ]
      );
      counts.inboxEvents += 1;
    }

    for (const snapshot of metrics) {
      if (!snapshot.period_start || !snapshot.period_end) continue;
      await client.query(
        `INSERT INTO metric_snapshots (user_id,period_start,period_end,metrics,created_at)
         VALUES ($1,$2::date,$3::date,$4::jsonb,$5)
         ON CONFLICT (user_id,period_start,period_end) DO UPDATE SET metrics=EXCLUDED.metrics`,
        [
          user.id, String(snapshot.period_start).slice(0, 10),
          String(snapshot.period_end).slice(0, 10),
          JSON.stringify(snapshot.metrics || {}), dateOrNow(snapshot.created_at)
        ]
      );
      counts.metrics += 1;
    }

    await client.query(
      `INSERT INTO audit_log (user_id, action, entity_type, entity_id, metadata)
       VALUES ($1,'data.imported','user_data',$1,$2::jsonb)`,
      [user.id, JSON.stringify({ mode, counts, format: payload.format || 'unknown', version: payload.version || null })]
    );

    return counts;
  });

  // Recalculate time totals after direct entry restore.
  await query(
    `UPDATE tasks t SET time_spent_minutes = COALESCE((
       SELECT SUM(duration_minutes) FROM time_entries te
        WHERE te.task_id=t.id AND te.ended_at IS NOT NULL
     ),0), client_updated_at=now()
     WHERE t.user_id=$1`,
    [user.id]
  );

  return sendJson(res, 200, { ok: true, mode, counts: result });
});
