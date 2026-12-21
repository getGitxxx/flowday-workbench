import { requireUser } from '../../../lib/auth.js';
import { sendJson, asyncHandler } from '../../../lib/http.js';
import { query } from '../../../lib/db.js';

const TABLES = [
  ['projects', 'SELECT * FROM projects WHERE user_id=$1 ORDER BY created_at'],
  ['tasks', 'SELECT * FROM tasks WHERE user_id=$1 ORDER BY created_at'],
  ['timeEntries', 'SELECT * FROM time_entries WHERE user_id=$1 ORDER BY started_at'],
  ['dailyPlans', 'SELECT * FROM daily_plans WHERE user_id=$1 ORDER BY plan_date'],
  ['dailyReports', 'SELECT * FROM daily_reports WHERE user_id=$1 ORDER BY report_date'],
  ['periodReports', 'SELECT * FROM period_reports WHERE user_id=$1 ORDER BY period_start'],
  ['savedViews', 'SELECT * FROM saved_views WHERE user_id=$1 ORDER BY created_at'],
  ['externalObjects', 'SELECT * FROM external_objects WHERE user_id=$1 ORDER BY created_at'],
  ['attachments', 'SELECT * FROM attachments WHERE user_id=$1 ORDER BY created_at'],
  ['inboxEvents', 'SELECT * FROM inbox_events WHERE user_id=$1 ORDER BY last_seen_at DESC'],
  ['reminders', 'SELECT * FROM reminders WHERE user_id=$1 ORDER BY created_at'],
  ['notifications', 'SELECT * FROM notifications WHERE user_id=$1 ORDER BY created_at'],
  ['metricSnapshots', 'SELECT * FROM metric_snapshots WHERE user_id=$1 ORDER BY period_start'],
  ['taskEvents', `SELECT te.* FROM task_events te JOIN tasks t ON t.id=te.task_id
                  WHERE t.user_id=$1 ORDER BY te.created_at`]
];

const DATE_ONLY_KEYS = new Set([
  'due_date',
  'plan_date',
  'report_date',
  'period_start',
  'period_end'
]);

const shanghaiDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
});

function serialize(row) {
  const out = {};
  for (const [key, value] of Object.entries(row)) {
    if (value instanceof Date && DATE_ONLY_KEYS.has(key)) {
      // pg returns DATE as a local-midnight Date. ISO serialization can move
      // it to the previous day in Asia/Shanghai, so format the calendar date
      // in the product timezone explicitly.
      out[key] = shanghaiDateFormatter.format(value);
    } else if (value instanceof Date) {
      out[key] = value.toISOString();
    } else if (typeof value === 'bigint') {
      out[key] = Number(value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

export default asyncHandler(async function fullExport(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return sendJson(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: '仅支持 GET。' } });
  }

  const data = {};
  const counts = {};
  for (const [key, sql] of TABLES) {
    const result = await query(sql, [user.id]);
    data[key] = result.rows.map(serialize);
    counts[key] = result.rowCount;
  }

  const links = await query(
    `SELECT tel.* FROM task_external_links tel
       JOIN tasks t ON t.id=tel.task_id
      WHERE t.user_id=$1`,
    [user.id]
  );
  data.taskExternalLinks = links.rows.map(serialize);
  counts.taskExternalLinks = links.rowCount;

  await query(
    `INSERT INTO audit_log (user_id, action, entity_type, entity_id, metadata)
     VALUES ($1,'data.exported','user_data',$3,$2::jsonb)`,
    [user.id, JSON.stringify({ counts, format: 'flowday-full-v2' }), user.id]
  );

  const payload = {
    app: 'flowday-workbench',
    format: 'flowday-full',
    version: 2,
    exportedAt: new Date().toISOString(),
    user: { id: user.id, email: user.email || null },
    counts,
    data
  };

  res.setHeader('content-disposition', `attachment; filename="flowday-full-export-${new Date().toISOString().slice(0, 10)}.json"`);
  return sendJson(res, 200, payload);
});
