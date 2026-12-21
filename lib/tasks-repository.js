const STATUSES = new Set(['todo', 'doing', 'done']);
const PRIORITIES = new Set(['low', 'normal', 'high']);

function parseDateOnly(value) {
  if (typeof value !== 'string') return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? null : value;
}

function timestamp(value, fallback = null) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value;
  }

  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return new Date(value);
  }

  if (typeof value === 'string' && value.trim()) {
    // Numeric epoch values may be serialized as strings; ISO timestamps are
    // common in JSON exports and must not collapse to the import time.
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric > 0 && /^\d+$/.test(value.trim())) {
      return new Date(numeric);
    }
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return new Date(parsed);
  }

  if (typeof fallback === 'number' && Number.isFinite(fallback) && fallback > 0) {
    return new Date(fallback);
  }
  if (fallback instanceof Date && !Number.isNaN(fallback.getTime())) {
    return fallback;
  }
  if (fallback) {
    const parsedFallback = Date.parse(fallback);
    if (Number.isFinite(parsedFallback)) return new Date(parsedFallback);
  }
  return null;
}

function normalizeTags(value) {
  const list = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/[,，;；]/)
      : [];

  const tags = [];
  for (const item of list) {
    const tag = String(item || '').trim().replace(/^#+/, '').replace(/\s+/g, ' ').slice(0, 12);
    if (tag && !tags.some((existing) => existing.toLowerCase() === tag.toLowerCase())) {
      tags.push(tag);
    }
    if (tags.length >= 8) break;
  }
  return tags;
}

export function normalizeIncomingTask(input, index = 0) {
  if (!input || typeof input !== 'object') return null;

  const id = typeof input.id === 'string' && /^[\w-]{1,100}$/.test(input.id) ? input.id : null;
  const title = typeof input.title === 'string' ? input.title.trim().slice(0, 120) : '';
  if (!id || !title) return null;

  const now = Date.now();
  const createdAtDate = timestamp(input.createdAt, new Date(now));
  const clientUpdatedAtDate = timestamp(input.updatedAt, createdAtDate);
  const status = STATUSES.has(input.status) ? input.status : 'todo';
  const priority = PRIORITIES.has(input.priority) ? input.priority : 'normal';
  const hasMarkdown = Object.prototype.hasOwnProperty.call(input, 'markdown') && typeof input.markdown === 'string';
  const hasChecklist = Object.prototype.hasOwnProperty.call(input, 'checklist') && Array.isArray(input.checklist);
  const projectIdProvided = Object.prototype.hasOwnProperty.call(input, 'projectId');
  const projectId = typeof input.projectId === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.projectId)
    ? input.projectId
    : null;

  return {
    id,
    title,
    note: typeof input.note === 'string' ? input.note.slice(0, 10_000) : '',
    status,
    priority,
    tags: normalizeTags(input.tags),
    dueDate: parseDateOnly(input.dueDate),
    sortIndex: Number.isFinite(Number(input.sortIndex)) ? Number(input.sortIndex) : index,
    archived: Boolean(input.archived),
    archivedAt: timestamp(input.archivedAt),
    completedAt: timestamp(input.completedAt),
    createdAt: createdAtDate,
    clientUpdatedAt: clientUpdatedAtDate,
    markdown: hasMarkdown ? input.markdown.slice(0, 100_000) : null,
    checklist: hasChecklist ? input.checklist.slice(0, 200) : null,
    estimateMinutes: Number.isFinite(Number(input.estimateMinutes)) ? Math.round(Number(input.estimateMinutes)) : null,
    recurrenceRule: normalizeRecurrenceRule(input.recurrenceRule),
    projectId,
    projectIdProvided,
    source: input.source && typeof input.source === 'object' ? input.source : null
  };
}

function normalizeRecurrenceRule(rule) {
  if (!rule || typeof rule !== 'object') return null;
  const frequency = rule.frequency === 'weekly' ? 'weekly' : rule.frequency === 'daily' ? 'daily' : null;
  if (!frequency) return null;
  const interval = Math.min(52, Math.max(1, Number.parseInt(rule.interval, 10) || 1));
  return { frequency, interval, active: rule.active !== false };
}

export function rowToTask(row) {
  const time = (value) => (value ? new Date(value).getTime() : null);
  return {
    id: row.id,
    title: row.title,
    note: row.note || '',
    status: row.status,
    priority: row.priority,
    tags: Array.isArray(row.tags) ? row.tags : [],
    dueDate: row.due_date || null,
    sortIndex: Number(row.sort_index || 0),
    archived: row.archived,
    archivedAt: time(row.archived_at),
    completedAt: time(row.completed_at),
    createdAt: time(row.created_at),
    updatedAt: time(row.client_updated_at || row.updated_at),
    deleted: Boolean(row.deleted_at),
    markdown: row.markdown || '',
    checklist: Array.isArray(row.checklist) ? row.checklist : [],
    estimateMinutes: row.estimate_minutes,
    timeSpentMinutes: Number(row.time_spent_minutes || 0),
    recurrenceRule: row.recurrence_rule || null,
    projectId: row.project_id || null,
    source: row.source || null
  };
}

const TASK_COLUMNS = `
    id, title, note, status, priority, tags,
    to_char(due_date, 'YYYY-MM-DD') AS due_date,
    sort_index, archived, archived_at, completed_at,
    created_at, updated_at, client_updated_at, deleted_at,
    markdown, checklist, estimate_minutes, time_spent_minutes,
    recurrence_rule, project_id, source
`;

export const TASK_SUMMARY_COLUMNS = `
    id, title, note, status, priority, tags,
    to_char(due_date, 'YYYY-MM-DD') AS due_date,
    sort_index, archived, archived_at, completed_at,
    created_at, updated_at, client_updated_at, deleted_at,
    estimate_minutes, time_spent_minutes, recurrence_rule, project_id, source,
    (markdown IS NOT NULL AND length(markdown) > 0) AS has_markdown,
    (jsonb_array_length(CASE WHEN jsonb_typeof(checklist)='array' THEN checklist ELSE '[]'::jsonb END) > 0) AS has_checklist
`;

function taskOrderBy() {
  return `
  ORDER BY
    array_position(ARRAY['todo', 'doing', 'done']::text[], status),
    sort_index,
    created_at`;
}

export async function listTasks(client, userId, { summary = false } = {}) {
  const columns = summary ? TASK_SUMMARY_COLUMNS : TASK_COLUMNS;
  const result = await client.query(
    `SELECT ${columns}
       FROM tasks
      WHERE user_id = $1 AND deleted_at IS NULL
      ${taskOrderBy()}`,
    [userId]
  );

  if (!summary) return result.rows.map(rowToTask);
  return result.rows.map(rowToTaskSummary);
}

export function rowToTaskSummary(row) {
  const task = rowToTask({ ...row, markdown: '', checklist: [] });
  // Omit large fields entirely so clients preserve locally cached details
  // during summary sync and lazily fetch them when opening the editor.
  delete task.markdown;
  delete task.checklist;
  task.summary = true;
  task.hasMarkdown = Boolean(row.has_markdown);
  task.hasChecklist = Boolean(row.has_checklist);
  return task;
}

export async function getTaskDetail(client, userId, taskId) {
  const result = await client.query(
    `SELECT ${TASK_COLUMNS}
       FROM tasks
      WHERE user_id = $1 AND id = $2 AND deleted_at IS NULL`,
    [userId, taskId]
  );
  return result.rows[0] ? rowToTask(result.rows[0]) : null;
}

export async function syncTasks(client, user, incomingTasks, deletedIds, options = {}) {
  const existingResult = await client.query(
    `SELECT id, client_updated_at, deleted_at FROM tasks WHERE user_id = $1`,
    [user.id]
  );
  const existing = new Map(existingResult.rows.map((row) => [row.id, row]));
  const projectResult = await client.query(
    `SELECT id FROM projects WHERE user_id=$1`,
    [user.id]
  ).catch((error) => {
    // Migration 0006 may not exist in isolated lightweight unit contexts, but
    // production/integration always migrates before requests.
    if (error.code === '42P01') return { rows: [] };
    throw error;
  });
  const validProjectIds = new Set(projectResult.rows.map((row) => row.id));

  const incomingIds = [...new Set(
    incomingTasks
      .map((input, index) => normalizeIncomingTask(input, index)?.id)
      .filter(Boolean)
  )];
  const retiredResult = incomingIds.length
    ? await client.query(
      `SELECT task_id FROM retired_task_ids
        WHERE user_id=$1 AND task_id = ANY($2::text[])`,
      [user.id, incomingIds]
    ).catch((error) => {
      if (error.code === '42P01') return { rows: [] };
      throw error;
    })
    : { rows: [] };
  const retiredIds = new Set(retiredResult.rows.map((row) => row.task_id));

  let upserted = 0;
  let skipped = 0;
  const staleConflictIds = [];
  const deletedConflictIds = [];
  const retiredConflictIds = [];

  for (let index = 0; index < incomingTasks.length; index += 1) {
    const task = normalizeIncomingTask(incomingTasks[index], index);
    if (!task) continue;

    if (task.projectId && !validProjectIds.has(task.projectId)) {
      task.projectId = null;
    }

    if (retiredIds.has(task.id)) {
      skipped += 1;
      retiredConflictIds.push(task.id);
      continue;
    }

    const current = existing.get(task.id);
    if (
      current?.client_updated_at &&
      task.clientUpdatedAt.getTime() < new Date(current.client_updated_at).getTime()
    ) {
      skipped += 1;
      if (current?.deleted_at) deletedConflictIds.push(current.id);
      else if (current?.id) staleConflictIds.push(current.id);
      continue;
    }

    // A deletion advances client_updated_at. Stale clients carrying the old
    // version must not clear deleted_at through the upsert path.
    if (
      current?.deleted_at &&
      task.clientUpdatedAt.getTime() <= new Date(current.client_updated_at).getTime()
    ) {
      skipped += 1;
      deletedConflictIds.push(current.id);
      continue;
    }

    const result = await client.query(
      `INSERT INTO tasks (
         id, user_id, title, note, status, priority, tags, due_date,
         sort_index, archived, archived_at, completed_at, created_at,
         client_updated_at, markdown, checklist, estimate_minutes, source,
         recurrence_rule, project_id, deleted_at
       )
       VALUES (
         $1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13,$14,
         COALESCE($15, ''), COALESCE($16::jsonb, '[]'::jsonb),
         $17,$18::jsonb,COALESCE($19::jsonb, NULL),
         CASE WHEN $21 THEN $20::uuid ELSE NULL END,
         NULL
       )
       ON CONFLICT (id) DO UPDATE SET
         title = EXCLUDED.title,
         note = EXCLUDED.note,
         status = EXCLUDED.status,
         priority = EXCLUDED.priority,
         tags = EXCLUDED.tags,
         due_date = EXCLUDED.due_date,
         sort_index = EXCLUDED.sort_index,
         archived = EXCLUDED.archived,
         archived_at = EXCLUDED.archived_at,
         completed_at = EXCLUDED.completed_at,
         client_updated_at = EXCLUDED.client_updated_at,
         markdown = COALESCE($15, tasks.markdown),
         checklist = COALESCE($16::jsonb, tasks.checklist),
         estimate_minutes = COALESCE(EXCLUDED.estimate_minutes, tasks.estimate_minutes),
         source = COALESCE(EXCLUDED.source, tasks.source),
         recurrence_rule = COALESCE($19::jsonb, tasks.recurrence_rule),
         project_id = CASE WHEN $21 THEN $20::uuid ELSE tasks.project_id END,
         deleted_at = NULL,
         version = tasks.version + 1
       WHERE tasks.user_id = EXCLUDED.user_id
         AND EXCLUDED.client_updated_at >= COALESCE(tasks.client_updated_at, tasks.updated_at)
         AND (
           tasks.deleted_at IS NULL
           OR EXCLUDED.client_updated_at > COALESCE(tasks.client_updated_at, tasks.updated_at)
         )
         AND (
              tasks.title IS DISTINCT FROM EXCLUDED.title
           OR tasks.note IS DISTINCT FROM EXCLUDED.note
           OR tasks.status IS DISTINCT FROM EXCLUDED.status
           OR tasks.priority IS DISTINCT FROM EXCLUDED.priority
           OR tasks.tags IS DISTINCT FROM EXCLUDED.tags
           OR tasks.due_date IS DISTINCT FROM EXCLUDED.due_date
           OR tasks.sort_index IS DISTINCT FROM EXCLUDED.sort_index
           OR tasks.archived IS DISTINCT FROM EXCLUDED.archived
           OR tasks.archived_at IS DISTINCT FROM EXCLUDED.archived_at
           OR tasks.completed_at IS DISTINCT FROM EXCLUDED.completed_at
           OR tasks.markdown IS DISTINCT FROM COALESCE($15, tasks.markdown)
           OR tasks.checklist IS DISTINCT FROM COALESCE($16::jsonb, tasks.checklist)
           OR tasks.estimate_minutes IS DISTINCT FROM COALESCE(EXCLUDED.estimate_minutes, tasks.estimate_minutes)
           OR tasks.source IS DISTINCT FROM COALESCE(EXCLUDED.source, tasks.source)
           OR tasks.project_id IS DISTINCT FROM CASE WHEN $21 THEN $20::uuid ELSE tasks.project_id END
           OR tasks.deleted_at IS NOT NULL
         )
       RETURNING (xmax = 0) AS inserted`,
      [
        task.id,
        user.id,
        task.title,
        task.note,
        task.status,
        task.priority,
        JSON.stringify(task.tags),
        task.dueDate,
        task.sortIndex,
        task.archived,
        task.archivedAt,
        task.completedAt,
        task.createdAt,
        task.clientUpdatedAt,
        task.markdown,
        task.checklist === null ? null : JSON.stringify(task.checklist),
        task.estimateMinutes,
        JSON.stringify(task.source),
        task.recurrenceRule ? JSON.stringify(task.recurrenceRule) : null,
        task.projectId,
        task.projectIdProvided
      ]
    );

    if (result.rowCount > 0) {
      upserted += 1;
      const inserted = result.rows[0]?.inserted;
      await client.query(
        `INSERT INTO task_events (task_id, user_id, event_type, payload)
         VALUES ($1, $2, $3, $4::jsonb)`,
        [
          task.id,
          user.id,
          inserted ? 'created' : 'synced_update',
          JSON.stringify({ status: task.status, title: task.title, source: 'cloud_sync' })
        ]
      );
    }
  }

  const validDeletedIds = [...new Set(
    (Array.isArray(deletedIds) ? deletedIds : [])
      .map((id) => (typeof id === 'string' && /^[\w-]{1,100}$/.test(id) ? id : null))
      .filter(Boolean)
  )];

  let deleted = 0;
  if (validDeletedIds.length > 0) {
    const deleteResult = await client.query(
      `UPDATE tasks
       SET deleted_at = now(),
           archived = false,
           -- The app/Postgres clocks can skew. Guarantee the deletion version
           -- is strictly newer than the last client version even if DB now() is behind.
           client_updated_at = GREATEST(
             COALESCE(client_updated_at, updated_at, now()), now()
           ) + interval '1 millisecond',
           version = version + 1
       WHERE user_id = $1
         AND id = ANY($2::text[])
         AND deleted_at IS NULL
       RETURNING id`,
      [user.id, validDeletedIds]
    );
    deleted = deleteResult.rowCount;

    for (const row of deleteResult.rows) {
      await client.query(
        `INSERT INTO task_events (task_id, user_id, event_type, payload)
         VALUES ($1, $2, 'deleted', '{"source":"cloud_sync"}'::jsonb)`,
        [row.id, user.id]
      );
    }
  }

  const conflicts = [];
  if (staleConflictIds.length) {
    const conflictResult = await client.query(
      `SELECT ${TASK_SUMMARY_COLUMNS}
         FROM tasks
        WHERE user_id=$1 AND id = ANY($2::text[]) AND deleted_at IS NULL`,
      [user.id, [...new Set(staleConflictIds)]]
    );
    const currentById = new Map(conflictResult.rows.map((row) => [row.id, row]));
    for (const id of [...new Set(staleConflictIds)]) {
      const row = currentById.get(id);
      if (row) {
        conflicts.push({
          id,
          reason: 'stale',
          deleted: false,
          serverUpdatedAt: row.updated_at,
          task: rowToTaskSummary(row)
        });
      }
    }
  }

  for (const id of new Set(deletedConflictIds)) {
    conflicts.push({
      id,
      reason: 'deleted_remote',
      deleted: true,
      task: null
    });
  }

  for (const id of new Set(retiredConflictIds)) {
    conflicts.push({
      id,
      reason: 'id_retired',
      retired: true,
      deleted: true,
      task: null
    });
  }

  const tasks = await listTasks(client, user.id, { summary: options.summary === true });
  return { tasks, upserted, skipped, deleted, conflicts };
}
