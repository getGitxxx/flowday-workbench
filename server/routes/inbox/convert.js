import crypto from 'node:crypto';
import { requireUser } from '../../../lib/auth.js';
import { sendJson, sendError, readJsonBody, asyncHandler } from '../../../lib/http.js';
import { query, withTransaction } from '../../../lib/db.js';
import { normalizeInboxRow } from '../../../lib/inbox.js';
import { normalizeIncomingTask, syncTasks } from '../../../lib/tasks-repository.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function eventMarkdown(event) {
  const lines = [
    '',
    `## 收件箱：${event.title}`,
    '',
    event.summary || '',
    event.url ? `[查看来源](${event.url})` : '',
    `来源：${event.source}/${event.event_type} · ${new Date(event.last_seen_at).toLocaleString('zh-CN')}`,
    ''
  ].filter((line) => line !== '');
  return `\n${lines.join('\n')}\n`;
}

export default asyncHandler(async function convertInboxEvent(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 POST 请求。');
  }

  const body = await readJsonBody(req, { limitBytes: 32_000 });
  const eventId = String(body.eventId || body.id || '');
  const mode = body.mode === 'append' ? 'append' : 'create';

  if (!UUID_RE.test(eventId)) return sendError(res, 400, 'INVALID_ID', '事件 ID 不合法。');

  const eventResult = await query(
    `SELECT * FROM inbox_events WHERE id=$1 AND user_id=$2`,
    [eventId, user.id]
  );
  const event = eventResult.rows[0];
  if (!event) return sendError(res, 404, 'EVENT_NOT_FOUND', '事件不存在。');

  let taskId = String(body.taskId || event.task_id || '');

  if (mode === 'append') {
    if (!taskId) return sendError(res, 400, 'TASK_ID_REQUIRED', '请选择要追加的任务。');

    const task = await query(
      `SELECT id, title FROM tasks
        WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL`,
      [taskId, user.id]
    );
    if (task.rowCount === 0) return sendError(res, 404, 'TASK_NOT_FOUND', '任务不存在。');

    await withTransaction(async (client) => {
      await client.query(
        `UPDATE tasks
            SET markdown = markdown || $2,
                client_updated_at = now()
          WHERE id=$1 AND user_id=$3`,
        [taskId, eventMarkdown(event), user.id]
      );

      await client.query(
        `INSERT INTO task_events (task_id, user_id, event_type, payload)
         VALUES ($1,$2,'inbox_appended',$3::jsonb)`,
        [taskId, user.id, JSON.stringify({ inboxEventId: event.id, source: event.source, title: event.title })]
      );

      await client.query(
        `UPDATE inbox_events
            SET status='actioned', task_id=$2, resolved_at=now()
          WHERE id=$1 AND user_id=$3`,
        [event.id, taskId, user.id]
      );
    });
  } else {
    const now = Date.now();
    const newTaskId = `inbox_${crypto.randomUUID()}`;
    const title = String(body.title || event.title || '来自收件箱的任务').slice(0, 120);
    const incoming = normalizeIncomingTask({
      id: newTaskId,
      title,
      note: String(event.summary || '').slice(0, 10_000),
      markdown: eventMarkdown(event),
      status: 'todo',
      priority: event.severity === 'error' ? 'high' : 'normal',
      tags: ['收件箱', event.source].slice(0, 3),
      dueDate: null,
      createdAt: now,
      updatedAt: now,
      source: {
        provider: event.source,
        url: event.url,
        inboxEventId: event.id,
        externalObjectId: event.external_object_id
      }
    }, 0);

    await withTransaction(async (client) => {
      await syncTasks(client, user, [incoming], []);
      await client.query(
        `UPDATE inbox_events
            SET status='actioned', task_id=$2, resolved_at=now()
          WHERE id=$1 AND user_id=$3`,
        [event.id, newTaskId, user.id]
      );
    });

    taskId = newTaskId;
  }

  const updated = await query(`SELECT * FROM inbox_events WHERE id=$1`, [event.id]);
  return sendJson(res, 200, {
    ok: true,
    taskId,
    mode,
    event: normalizeInboxRow(updated.rows[0])
  });
});
