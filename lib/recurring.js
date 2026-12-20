import { query, withTransaction } from './db.js';
import { shanghaiDate } from './day.js';

function addPeriod(dateString, rule) {
  const date = new Date(`${dateString}T12:00:00+08:00`);
  const amount = Number(rule.interval) || 1;
  if (rule.frequency === 'weekly') date.setDate(date.getDate() + amount * 7);
  else date.setDate(date.getDate() + amount);
  return date.toISOString().slice(0, 10);
}

function recurrenceKey(taskId, dueDate) {
  return `recur_${String(taskId).replaceAll('-', '').slice(0, 32)}_${dueDate.replaceAll('-', '')}`;
}

export async function processRecurringTasks(userId = null) {
  const params = [];
  const userClause = userId ? 'AND user_id = $1' : '';
  if (userId) params.push(userId);

  const result = await query(
    `SELECT id, user_id, title, note, priority, tags, due_date, sort_index,
            markdown, checklist, estimate_minutes, recurrence_rule, completed_at, status
       FROM tasks
      WHERE deleted_at IS NULL
        AND status='done'
        AND recurrence_rule IS NOT NULL
        AND COALESCE((recurrence_rule->>'active')::boolean, true) = true
        ${userClause}`,
    params
  );

  const generated = [];

  for (const task of result.rows) {
    const rule = task.recurrence_rule || {};
    if (!['daily', 'weekly'].includes(rule.frequency)) continue;

    const baseDate = task.due_date
      ? shanghaiDate(new Date(task.due_date))
      : shanghaiDate(new Date(task.completed_at || Date.now()));
    const nextDue = addPeriod(baseDate, rule);
    const nextId = recurrenceKey(task.id, nextDue);

    const insert = await withTransaction(async (client) => {
      const created = await client.query(
        `INSERT INTO tasks (
           id, user_id, title, note, status, priority, tags, due_date,
           sort_index, archived, completed_at, created_at, client_updated_at,
           markdown, checklist, estimate_minutes, time_spent_minutes,
           recurrence_rule, source
         )
         SELECT
           $3, user_id, title, note, 'todo', priority, tags, $4::date,
           sort_index, false, NULL, now(), now(),
           markdown, checklist, estimate_minutes, 0,
           recurrence_rule,
           jsonb_set(
             CASE WHEN jsonb_typeof(source) = 'object' THEN source ELSE '{}'::jsonb END,
             '{recurringFrom}', to_jsonb($1::text), true
           )
         FROM tasks
         WHERE id=$1 AND user_id=$2
         ON CONFLICT (id) DO NOTHING
         RETURNING id, title, due_date`,
        [task.id, task.user_id, nextId, nextDue]
      );

      if (created.rowCount > 0) {
        await client.query(
          `INSERT INTO task_events (task_id, user_id, event_type, payload)
           VALUES ($1,$2,'recurring_created',$3::jsonb)`,
          [nextId, task.user_id, JSON.stringify({ fromTaskId: task.id, dueDate: nextDue, rule })]
        );
        return created.rows[0];
      }
      return null;
    });

    if (insert) generated.push({ taskId: insert.id, title: insert.title, dueDate: nextDue, fromTaskId: task.id });
  }

  return { candidates: result.rowCount, generated };
}
