export async function recalcTaskTime(client, taskId) {
  if (!taskId) return;
  await client.query(
    `UPDATE tasks t
        SET time_spent_minutes = COALESCE((
          SELECT SUM(te.duration_minutes)::int
            FROM time_entries te
           WHERE te.task_id = t.id
             AND te.ended_at IS NOT NULL
        ), 0),
        client_updated_at = now()
      WHERE t.id = $1`,
    [taskId]
  );
}

export function normalizeEntryRow(row) {
  return {
    id: row.id,
    taskId: row.task_id,
    taskTitle: row.task_title,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    durationMinutes: row.duration_minutes,
    note: row.note,
    source: row.source,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export const ENTRY_SELECT = `
  SELECT te.*, t.title AS task_title
    FROM time_entries te
    JOIN tasks t ON t.id = te.task_id
`;
