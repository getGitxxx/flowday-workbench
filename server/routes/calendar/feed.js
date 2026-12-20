import { query } from '../../../lib/db.js';
import { hashCalendarToken } from '../../../lib/notifications.js';

function escapeIcs(text) {
  return String(text || '')
    .replaceAll('\\', '\\\\')
    .replaceAll(';', '\\;')
    .replaceAll(',', '\\,')
    .replaceAll('\n', '\\n');
}

function foldLine(line) {
  // RFC 5545 line folding, using octet-safe-ish UTF-8 chunking.
  if (Buffer.byteLength(line, 'utf8') <= 73) return line;
  const parts = [];
  let current = '';
  for (const char of line) {
    if (Buffer.byteLength(current + char, 'utf8') > 70) {
      parts.push(current);
      current = ' ' + char;
    } else {
      current += char;
    }
  }
  if (current) parts.push(current);
  return parts.join('\r\n');
}

export default async function calendarFeed(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const token = url.searchParams.get('token') || '';
  if (!token.startsWith('fdtcal_')) {
    res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' });
    return res.end('Unauthorized');
  }

  const tokenHash = hashCalendarToken(token);
  const tokenResult = await query(
    `SELECT id,user_id FROM calendar_tokens
      WHERE token_hash=$1 AND revoked_at IS NULL`,
    [tokenHash]
  );

  if (tokenResult.rowCount === 0) {
    res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' });
    return res.end('Invalid or revoked calendar token');
  }

  const calendarToken = tokenResult.rows[0];
  await query(`UPDATE calendar_tokens SET last_used_at=now() WHERE id=$1`, [calendarToken.id]);

  const tasks = await query(
    `SELECT id,title,note,due_date,status,priority
       FROM tasks
      WHERE user_id=$1
        AND deleted_at IS NULL
        AND archived=false
        AND due_date IS NOT NULL
      ORDER BY due_date
      LIMIT 500`,
    [calendarToken.user_id]
  );

  const appUrl = process.env.APP_URL
    || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : 'https://flowday-workbench.vercel.app');

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Flowday//Task Calendar//CN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:Flowday 任务截止日期'
  ];

  for (const task of tasks.rows) {
    const date = String(task.due_date).slice(0, 10).replaceAll('-', '');
    const uid = `task-${task.id}@flowday-workbench`;
    const description = [
      task.note || '',
      `状态: ${task.status}`,
      `${appUrl}/?task=${task.id}`
    ].filter(Boolean).join('\n');

    lines.push(
      'BEGIN:VEVENT',
      `UID:${uid}`,
      `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').split('.')[0]}Z`,
      `DTSTART;VALUE=DATE:${date}`,
      `SUMMARY:${escapeIcs(task.title)}`,
      `DESCRIPTION:${escapeIcs(description)}`,
      `URL:${appUrl}/?task=${task.id}`,
      `STATUS:${task.status === 'done' ? 'COMPLETED' : 'CONFIRMED'}`,
      'END:VEVENT'
    );
  }

  lines.push('END:VCALENDAR');
  const ics = lines.map(foldLine).join('\r\n') + '\r\n';

  res.writeHead(200, {
    'content-type': 'text/calendar; charset=utf-8',
    'cache-control': 'private, max-age=300',
    'content-disposition': 'attachment; filename="flowday.ics"'
  });
  res.end(ics);
}
