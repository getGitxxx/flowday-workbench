import crypto from 'node:crypto';

export function inboxFingerprint(parts) {
  const value = parts.filter(Boolean).join(':').toLowerCase();
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function normalizeInboxRow(row) {
  return {
    id: row.id,
    source: row.source,
    eventType: row.event_type,
    severity: row.severity,
    title: row.title,
    summary: row.summary,
    url: row.url,
    repo: row.repo_full_name,
    externalObjectId: row.external_object_id,
    taskId: row.task_id,
    occurrenceCount: row.occurrence_count,
    status: row.status,
    payload: row.payload,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
    resolvedAt: row.resolved_at
  };
}

export async function upsertInboxEvent(clientOrQuery, userId, event) {
  const db = typeof clientOrQuery?.query === 'function'
    ? clientOrQuery
    : { query: clientOrQuery };

  const fingerprint = event.fingerprint || inboxFingerprint([
    event.source,
    event.eventType,
    event.externalId || event.externalObjectId || event.title
  ]);

  const result = await db.query(
    `INSERT INTO inbox_events (
       user_id, fingerprint, source, event_type, severity, title, summary,
       url, repo_full_name, external_object_id, task_id, status, payload,
       first_seen_at, last_seen_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'unread',$12::jsonb,now(),now())
     ON CONFLICT (fingerprint) DO UPDATE SET
       event_type = EXCLUDED.event_type,
       severity = EXCLUDED.severity,
       title = EXCLUDED.title,
       summary = EXCLUDED.summary,
       url = COALESCE(EXCLUDED.url, inbox_events.url),
       repo_full_name = COALESCE(EXCLUDED.repo_full_name, inbox_events.repo_full_name),
       external_object_id = COALESCE(EXCLUDED.external_object_id, inbox_events.external_object_id),
       task_id = COALESCE(EXCLUDED.task_id, inbox_events.task_id),
       payload = EXCLUDED.payload,
       occurrence_count = inbox_events.occurrence_count + 1,
       last_seen_at = now(),
       resolved_at = CASE WHEN inbox_events.status = 'unread' THEN NULL ELSE inbox_events.resolved_at END
     RETURNING *`,
    [
      userId,
      fingerprint,
      event.source,
      String(event.eventType || 'event').slice(0, 100),
      event.severity || 'info',
      String(event.title || '未命名事件').slice(0, 200),
      String(event.summary || '').slice(0, 2000),
      event.url ? String(event.url).slice(0, 2000) : null,
      event.repoFullName || null,
      event.externalObjectId || null,
      event.taskId || null,
      JSON.stringify(event.payload || {})
    ]
  );

  return normalizeInboxRow(result.rows[0]);
}

export function summarizeGenericEvent(eventType, payload = {}) {
  const title =
    payload.title ||
    payload.message ||
    payload.error ||
    payload.deployment?.description ||
    `${eventType} 事件`;

  const summary =
    payload.summary ||
    payload.description ||
    payload.repository?.full_name ||
    payload.repo ||
    '';

  const url =
    payload.html_url ||
    payload.url ||
    payload.deployment?.url ||
    payload.link ||
    null;

  const severity = ['error', 'failure', 'failed', 'alert', 'critical'].includes(
    String(payload.severity || payload.level || payload.status || '').toLowerCase()
  ) ? 'error'
    : ['warning', 'pending'].includes(String(payload.severity || payload.level || payload.status || '').toLowerCase())
      ? 'warning'
      : 'info';

  return { title: String(title).slice(0, 200), summary: String(summary).slice(0, 2000), url, severity };
}
