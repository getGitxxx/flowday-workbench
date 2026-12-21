import crypto from 'node:crypto';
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

function deterministicHash(userId, namespace, value) {
  return crypto.createHash('sha256').update(`${userId}:${namespace}:${value}`).digest('hex');
}

function mapTaskId(userId, oldId) {
  return `imp_${deterministicHash(userId, 'task', oldId).slice(0, 32)}`;
}

function mapUuid(userId, namespace, oldId) {
  const hex = deterministicHash(userId, namespace, String(oldId || crypto.randomUUID()));
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function rewriteTaskLinks(markdown, taskIdMap) {
  if (typeof markdown !== 'string' || taskIdMap.size === 0) return markdown;
  let result = markdown;
  for (const [oldId, newId] of taskIdMap) {
    if (!oldId || oldId === newId) continue;
    const pattern = new RegExp(`([?&]task=)${escapeRegExp(oldId)}(?=[&\\s)"'#]|$)`, 'g');
    result = result.replace(pattern, `$1${newId}`);
  }
  return result;
}

function remapReportData(generatedData, taskIdMap, projectIdMap = new Map()) {
  if (!generatedData || typeof generatedData !== 'object' || Array.isArray(generatedData)) {
    return {};
  }
  const mapIds = (ids, mapper) => [...new Set(
    (Array.isArray(ids) ? ids : [])
      .map((id) => mapper.get(String(id)))
      .filter(Boolean)
  )];
  return {
    ...generatedData,
    taskIds: mapIds(generatedData.taskIds, taskIdMap),
    focusTaskIds: mapIds(generatedData.focusTaskIds, taskIdMap),
    projectIds: mapIds(generatedData.projectIds, projectIdMap)
  };
}

export default asyncHandler(async function fullImport(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 POST。');
  }

  const MAX_IMPORT_BYTES = 4_000_000;
  const contentLength = Number(req.headers['content-length'] || 0);
  if (contentLength > MAX_IMPORT_BYTES) {
    return sendError(res, 413, 'BODY_TOO_LARGE', '导入文件超过 4MB，请拆分后恢复。');
  }

  const body = await readJsonBody(req, { limitBytes: MAX_IMPORT_BYTES });
  if (Buffer.byteLength(JSON.stringify(body), 'utf8') > MAX_IMPORT_BYTES) {
    return sendError(res, 413, 'BODY_TOO_LARGE', '导入内容超过 4MB。');
  }
  const payload = body?.data && typeof body.data === 'object' ? body.data : body;
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.tasks)) {
    return sendError(res, 400, 'INVALID_EXPORT', '导出文件缺少 tasks 数组或 data 包装。');
  }

  const mode = body.mode === 'replace' ? 'replace' : 'merge';
  if (mode === 'replace' && body.confirm !== true) {
    return sendError(res, 400, 'CONFIRM_REQUIRED', '替换模式需要 confirm=true。');
  }

  const tasks = payload.tasks;
  const projects = asArray(payload.projects);
  if (tasks.length > 3000) return sendError(res, 400, 'TOO_MANY_TASKS', '单次最多导入 3000 个任务。');

  const normalizedTasks = [];
  const taskIds = new Set();
  for (const [index, raw] of tasks.entries()) {
    const rawDueDate = raw.due_date ?? raw.dueDate;
    // Older exports serialized DATE columns as full ISO timestamps. Keep the
    // calendar date prefix; normalizeIncomingTask only accepts YYYY-MM-DD.
    const dueDate = typeof rawDueDate === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(rawDueDate)
      ? rawDueDate.slice(0, 10)
      : rawDueDate;
    const task = normalizeIncomingTask({
      ...raw,
      updatedAt: raw.updated_at || raw.updatedAt || raw.client_updated_at,
      createdAt: raw.created_at || raw.createdAt,
      dueDate,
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

  const taskIdMap = new Map();
  for (const task of normalizedTasks) {
    const newId = mapTaskId(user.id, task.id);
    taskIdMap.set(task.id, newId);
    task.id = newId;
  }

  const projectIdMap = new Map();
  for (const project of projects) {
    if (project.id) projectIdMap.set(project.id, mapUuid(user.id, 'project', project.id));
  }

  normalizedTasks.forEach((task, index) => {
    const rawProjectId = tasks[index]?.project_id ?? tasks[index]?.projectId;
    if (rawProjectId && projectIdMap.has(rawProjectId)) {
      task.projectId = projectIdMap.get(rawProjectId);
      task.projectIdProvided = true;
    }
  });

  const timeEntries = asArray(payload.timeEntries);
  const views = asArray(payload.savedViews);
  const plans = asArray(payload.dailyPlans);
  const reports = asArray(payload.dailyReports);
  const periodReports = asArray(payload.periodReports);
  const externalObjects = asArray(payload.externalObjects);
  const links = asArray(payload.taskExternalLinks);
  const attachments = asArray(payload.attachments);
  const inboxEvents = asArray(payload.inboxEvents);
  const reminders = asArray(payload.reminders);
  const notifications = asArray(payload.notifications);
  const metrics = asArray(payload.metricSnapshots);

  const reminderIdMap = new Map();
  for (const reminder of reminders) {
    if (reminder.id) reminderIdMap.set(reminder.id, mapUuid(user.id, 'reminder', reminder.id));
  }
  const notificationIdMap = new Map();
  for (const notification of notifications) {
    if (notification.id) notificationIdMap.set(notification.id, mapUuid(user.id, 'notification', notification.id));
  }

  const externalObjectMap = new Map();
  for (const object of externalObjects) {
    if (object.id) externalObjectMap.set(object.id, mapUuid(user.id, 'external_object', object.id));
  }
  const viewIdMap = new Map();
  for (const view of views) {
    if (view.id) viewIdMap.set(view.id, mapUuid(user.id, 'saved_view', view.id));
  }
  const attachmentIdMap = new Map();
  for (const attachment of attachments) {
    if (attachment.id) attachmentIdMap.set(attachment.id, mapUuid(user.id, 'attachment', attachment.id));
  }
  const timeEntryIdMap = new Map();
  for (const entry of timeEntries) {
    if (entry.id) timeEntryIdMap.set(entry.id, mapUuid(user.id, 'time_entry', entry.id));
  }
  const inboxIdMap = new Map();
  for (const event of inboxEvents) {
    if (event.id) inboxIdMap.set(event.id, mapUuid(user.id, 'inbox_event', event.id));
  }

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
      projects: 0, tasks: 0, timeEntries: 0, views: 0, plans: 0, reports: 0,
      periodReports: 0,
      externalObjects: 0, links: 0, attachments: 0, attachmentsSkippedDeleted: 0,
      inboxEvents: 0, reminders: 0, notifications: 0, metrics: 0, taskEvents: 0,
      tasksDeletedState: 0
    };

    const retiredTaskIds = new Set(
      tasks
        .map((task) => (task?.id === undefined || task?.id === null ? '' : String(task.id)))
        .filter((id) => id && id.length <= 100)
    );

    if (mode === 'replace') {
      const existingIds = await client.query(
        `SELECT id FROM tasks WHERE user_id=$1`,
        [user.id]
      );
      for (const row of existingIds.rows) retiredTaskIds.add(row.id);

      // task_external_links is keyed only by task/external object and has no
      // user_id column; remove links through the owned task set first.
      await client.query(
        `DELETE FROM task_external_links
          WHERE task_id IN (SELECT id FROM tasks WHERE user_id=$1)`,
        [user.id]
      );

      const tables = [
        'notifications', 'reminders', 'inbox_events', 'attachments', 'time_entries',
        'task_events', 'tasks', 'external_objects',
        'period_reports', 'daily_reports', 'daily_plans', 'saved_views', 'metric_snapshots',
        'projects'
      ];
      for (const table of tables) {
        await client.query(`DELETE FROM ${table} WHERE user_id=$1`, [user.id]);
      }

      // Retire every pre-replace ID except the deterministic IDs created by
      // this import. This blocks stale clients and offline queues from
      // re-inserting the deleted dataset under its old IDs.
      const newTaskIds = new Set(taskIdMap.values());
      const idsToRetire = [...retiredTaskIds].filter((id) => !newTaskIds.has(id));
      if (idsToRetire.length) {
        await client.query(
          `INSERT INTO retired_task_ids (user_id, task_id, reason)
           SELECT $1, task_id, 'import_replace'
             FROM unnest($2::text[]) AS task_id
           ON CONFLICT (user_id, task_id) DO NOTHING`,
          [user.id, idsToRetire]
        );
      }
    }

    for (const project of projects) {
      const mappedProjectId = projectIdMap.get(project.id);
      if (!mappedProjectId || !project.name) continue;
      await client.query(
        `INSERT INTO projects (id,user_id,name,color,sort_index,archived_at,created_at,updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (id) DO UPDATE SET
           name=EXCLUDED.name,
           color=EXCLUDED.color,
           sort_index=EXCLUDED.sort_index,
           archived_at=EXCLUDED.archived_at`,
        [
          mappedProjectId,
          user.id,
          String(project.name).trim().slice(0, 60),
          /^#[0-9a-fA-F]{6}$/.test(project.color || '') ? project.color : '#7aa86b',
          Number(project.sort_index) || 0,
          project.archived_at ? dateOrNow(project.archived_at) : null,
          dateOrNow(project.created_at),
          dateOrNow(project.updated_at)
        ]
      );
      counts.projects += 1;
    }

    const mappedTaskIds = normalizedTasks.map((task) => task.id);

    // A previous replace of a different backup set may have retired these
    // deterministic IDs. Restoring a backup must pardon the IDs that this
    // import is explicitly recreating.
    if (mappedTaskIds.length) {
      await client.query(
        `DELETE FROM retired_task_ids
          WHERE user_id=$1 AND task_id = ANY($2::text[])`,
        [user.id, mappedTaskIds]
      );
    }

    const syncResult = await syncTasks(client, user, normalizedTasks, []);
    const retiredRejects = (syncResult.conflicts || [])
      .filter((conflict) => conflict.reason === 'id_retired');
    if (retiredRejects.length) {
      const error = new Error('部分导入任务 ID 仍处于退役状态，已回滚以避免数据不完整。');
      error.statusCode = 409;
      error.code = 'IMPORT_ID_RETIRED';
      throw error;
    }
    counts.tasks = syncResult.upserted;

    // syncTasks models active tasks; restore archive/deletion state from export.
    for (const rawTask of tasks) {
      const mappedTaskId = taskIdMap.get(String(rawTask.id));
      if (!mappedTaskId) continue;
      const deletedAt = rawTask.deleted_at ? dateOrNow(rawTask.deleted_at) : null;
      const archivedAt = rawTask.archived_at ? dateOrNow(rawTask.archived_at) : null;
      if (deletedAt || rawTask.archived || archivedAt) {
        await client.query(
          `UPDATE tasks
              SET deleted_at=$3,
                  archived=$4,
                  archived_at=$5
            WHERE id=$1 AND user_id=$2`,
          [mappedTaskId, user.id, deletedAt, Boolean(rawTask.archived), archivedAt]
        );
        if (deletedAt) counts.tasksDeletedState += 1;
      }
    }

    for (const object of externalObjects) {
      if (!object.id || !UUID_RE.test(object.id)) continue;
      const newObjectId = externalObjectMap.get(object.id);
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
          newObjectId, user.id, object.provider || 'github', object.object_type || 'issue',
          object.repo_full_name || null, String(object.external_id || object.id), object.number || null,
          object.title || '', object.state || 'unknown', object.url || null, object.commit_sha || null,
          JSON.stringify(object.payload || {}), dateOrNow(object.external_updated_at),
          dateOrNow(object.last_synced_at), dateOrNow(object.created_at), new Date()
        ]
      );
      counts.externalObjects += 1;
    }

    for (const link of links) {
      const mappedTaskId = taskIdMap.get(link.task_id);
      const mappedObjectId = externalObjectMap.get(link.external_object_id);
      if (!mappedTaskId || !mappedObjectId) continue;
      const inserted = await client.query(
        `INSERT INTO task_external_links (task_id, external_object_id, relation, created_at)
         VALUES ($1,$2,$3,$4)
         ON CONFLICT (task_id, external_object_id, relation) DO NOTHING`,
        [mappedTaskId, mappedObjectId, link.relation || 'related', dateOrNow(link.created_at)]
      );
      if (inserted.rowCount > 0) counts.links += 1;
    }

    for (const event of asArray(payload.taskEvents)) {
      const mappedTaskId = taskIdMap.get(event.task_id);
      if (!mappedTaskId || !event.event_type) continue;
      await client.query(
        `INSERT INTO task_events (task_id, user_id, event_type, payload, created_at)
         VALUES ($1,$2,$3,$4::jsonb,$5)`,
        [
          mappedTaskId, user.id, String(event.event_type).slice(0, 100),
          JSON.stringify(event.payload || {}), dateOrNow(event.created_at)
        ]
      );
      counts.taskEvents += 1;
    }

    for (const entry of timeEntries) {
      if (!UUID_RE.test(entry.id)) continue;
      const mappedEntryId = timeEntryIdMap.get(entry.id);
      const mappedTaskId = taskIdMap.get(entry.task_id);
      if (!mappedEntryId || !mappedTaskId) continue;
      await client.query(
        `INSERT INTO time_entries
           (id,task_id,user_id,started_at,ended_at,duration_minutes,note,source,created_at,updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT (id) DO UPDATE SET
           task_id=EXCLUDED.task_id, started_at=EXCLUDED.started_at, ended_at=EXCLUDED.ended_at,
           duration_minutes=EXCLUDED.duration_minutes, note=EXCLUDED.note, source=EXCLUDED.source`,
        [
          mappedEntryId, mappedTaskId, user.id, dateOrNow(entry.started_at),
          entry.ended_at ? dateOrNow(entry.ended_at) : null,
          Math.round(Number(entry.duration_minutes) || 0),
          String(entry.note || ''), ['manual', 'timer'].includes(entry.source) ? entry.source : 'manual',
          dateOrNow(entry.created_at), new Date()
        ]
      );
      counts.timeEntries += 1;
    }

    for (const view of views) {
      const mappedViewId = viewIdMap.get(view.id);
      if (!mappedViewId) continue;
      await client.query(
        `INSERT INTO saved_views (id,user_id,name,config,is_default,sort_index,created_at,updated_at)
         VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8)
         ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name,config=EXCLUDED.config,sort_index=EXCLUDED.sort_index`,
        [
          mappedViewId, user.id, String(view.name || '导入视图').slice(0, 100),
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
          JSON.stringify(asArray(plan.focus_task_ids).map((id) => taskIdMap.get(id)).filter(Boolean)),
          String(plan.blocked || ''),
          String(plan.tomorrow || ''), String(plan.notes || ''),
          dateOrNow(plan.created_at), new Date()
        ]
      );
      counts.plans += 1;
    }

    for (const report of reports) {
      if (!report.report_date || typeof report.content_md !== 'string') continue;
      const remappedContent = rewriteTaskLinks(report.content_md, taskIdMap).slice(0, 100000);
      const remappedData = remapReportData(report.generated_data, taskIdMap, projectIdMap);
      await client.query(
        `INSERT INTO daily_reports (user_id,report_date,content_md,generated_data,edited,created_at,updated_at)
         VALUES ($1,$2::date,$3,$4::jsonb,$5,$6,$7)
         ON CONFLICT (user_id,report_date) DO UPDATE SET
           content_md=EXCLUDED.content_md,generated_data=EXCLUDED.generated_data,edited=EXCLUDED.edited`,
        [
          user.id, String(report.report_date).slice(0, 10), remappedContent,
          JSON.stringify(remappedData), Boolean(report.edited),
          dateOrNow(report.created_at), new Date()
        ]
      );
      counts.reports += 1;
    }

    for (const report of periodReports) {
      const periodType = report.period_type === 'month' ? 'month' : report.period_type === 'week' ? 'week' : null;
      if (
        !periodType
        || !report.period_start
        || !report.period_end
        || typeof report.content_md !== 'string'
      ) continue;

      const remappedContent = rewriteTaskLinks(report.content_md, taskIdMap).slice(0, 120_000);
      const remappedData = remapReportData(report.generated_data, taskIdMap, projectIdMap);
      await client.query(
        `INSERT INTO period_reports
           (user_id,period_type,period_start,period_end,content_md,generated_data,edited,created_at,updated_at)
         VALUES ($1,$2,$3::date,$4::date,$5,$6::jsonb,$7,$8,$9)
         ON CONFLICT (user_id, period_type, period_start) DO UPDATE SET
           period_end=EXCLUDED.period_end,
           content_md=EXCLUDED.content_md,
           generated_data=EXCLUDED.generated_data,
           edited=EXCLUDED.edited`,
        [
          user.id,
          periodType,
          String(report.period_start).slice(0, 10),
          String(report.period_end).slice(0, 10),
          remappedContent,
          JSON.stringify(remappedData),
          Boolean(report.edited),
          dateOrNow(report.created_at),
          new Date()
        ]
      );
      counts.periodReports += 1;
    }

    for (const attachment of attachments) {
      if (attachment.deleted_at) {
        counts.attachmentsSkippedDeleted += 1;
        continue;
      }
      const mappedAttachmentId = attachmentIdMap.get(attachment.id);
      const mappedTaskId = taskIdMap.get(attachment.task_id);
      if (!mappedAttachmentId || !mappedTaskId) continue;
      await client.query(
        `INSERT INTO attachments
           (id,task_id,user_id,filename,mime_type,size_bytes,storage_provider,pathname,url,created_at,search_text)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT (id) DO UPDATE SET
           filename=EXCLUDED.filename,
           search_text=EXCLUDED.search_text,
           deleted_at=NULL`,
        [
          mappedAttachmentId, mappedTaskId, user.id, String(attachment.filename || 'file'),
          String(attachment.mime_type || 'application/octet-stream'), Number(attachment.size_bytes) || 0,
          attachment.storage_provider || 'vercel_blob', attachment.pathname || null,
          attachment.url || null, dateOrNow(attachment.created_at),
          typeof attachment.search_text === 'string' ? attachment.search_text.slice(0, 200_000) : null
        ]
      );
      counts.attachments += 1;
    }

    for (const event of inboxEvents) {
      if (!event.fingerprint || !event.source || !event.title) continue;
      const mappedInboxId = inboxIdMap.get(event.id) || mapUuid(user.id, 'inbox_event', event.fingerprint);
      const mappedObjectId = externalObjectMap.get(event.external_object_id) || null;
      const mappedTaskId = taskIdMap.get(event.task_id) || null;
      const inserted = await client.query(
        `INSERT INTO inbox_events
           (id,user_id,fingerprint,source,event_type,severity,title,summary,url,repo_full_name,
            external_object_id,task_id,occurrence_count,status,payload,first_seen_at,last_seen_at,resolved_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16,$17,$18)
         ON CONFLICT (fingerprint) DO NOTHING`,
        [
          mappedInboxId, user.id, `import:${user.id}:${event.fingerprint}`,
          event.source, event.event_type || 'event', event.severity || 'info', event.title,
          event.summary || '', event.url || null, event.repo_full_name || null,
          mappedObjectId, mappedTaskId,
          Number(event.occurrence_count) || 1, event.status || 'unread',
          JSON.stringify(event.payload || {}), dateOrNow(event.first_seen_at),
          dateOrNow(event.last_seen_at), event.resolved_at ? dateOrNow(event.resolved_at) : null
        ]
      );
      if (inserted.rowCount > 0) counts.inboxEvents += 1;
    }

    for (const reminder of reminders) {
      const mappedReminderId = reminderIdMap.get(reminder.id);
      if (!mappedReminderId || !reminder.remind_at) continue;
      const mappedTaskId = taskIdMap.get(reminder.task_id) || null;
      const inserted = await client.query(
        `INSERT INTO reminders
           (id,user_id,task_id,kind,remind_at,status,snoozed_until,channel,payload,created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10)
         ON CONFLICT (id) DO NOTHING`,
        [
          mappedReminderId, user.id, mappedTaskId,
          ['due', 'daily_plan', 'recurring', 'custom'].includes(reminder.kind) ? reminder.kind : 'custom',
          dateOrNow(reminder.remind_at),
          ['pending', 'sent', 'snoozed', 'cancelled'].includes(reminder.status) ? reminder.status : 'pending',
          reminder.snoozed_until ? dateOrNow(reminder.snoozed_until) : null,
          ['in_app', 'webhook'].includes(reminder.channel) ? reminder.channel : 'in_app',
          JSON.stringify(reminder.payload || {}),
          dateOrNow(reminder.created_at)
        ]
      );
      if (inserted.rowCount > 0) counts.reminders += 1;
    }

    for (const notification of notifications) {
      const mappedNotificationId = notificationIdMap.get(notification.id);
      if (!mappedNotificationId || !notification.dedupe_key) continue;
      const mappedReminderId = reminderIdMap.get(notification.reminder_id) || null;
      const inserted = await client.query(
        `INSERT INTO notifications
           (id,user_id,reminder_id,channel,destination,title,body,status,dedupe_key,
            payload,attempts,error,sent_at,read_at,created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14,$15)
         ON CONFLICT (dedupe_key) DO NOTHING`,
        [
          mappedNotificationId, user.id, mappedReminderId,
          notification.channel || 'in_app', notification.destination || null,
          String(notification.title || '通知').slice(0, 200),
          String(notification.body || '').slice(0, 2000),
          ['pending', 'sent', 'failed', 'read'].includes(notification.status) ? notification.status : 'pending',
          `import:${user.id}:${notification.dedupe_key}`,
          JSON.stringify(notification.payload || {}),
          Number(notification.attempts) || 0,
          notification.error || null,
          notification.sent_at ? dateOrNow(notification.sent_at) : null,
          notification.read_at ? dateOrNow(notification.read_at) : null,
          dateOrNow(notification.created_at)
        ]
      );
      if (inserted.rowCount > 0) counts.notifications += 1;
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
       VALUES ($1,'data.imported','user_data',$3,$2::jsonb)`,
      [user.id, JSON.stringify({ mode, counts, format: payload.format || 'unknown', version: payload.version || null }), user.id]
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
