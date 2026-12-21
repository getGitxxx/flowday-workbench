import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const describeIntegration = TEST_DATABASE_URL ? test.describe : test.describe.skip;

if (TEST_DATABASE_URL) {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.APP_SECRET = process.env.APP_SECRET || 'integration-app-secret-0123456789';
  process.env.CRON_SECRET = process.env.CRON_SECRET || 'integration-cron-secret';
  process.env.WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || 'integration-webhook-secret-0123456789';
}

const EMAIL = 'integration@flowday.test';
const PASSWORD = 'Integration!2026';

describeIntegration('Flowday API + Postgres integration', { concurrency: false }, () => {
  let query;
  let closePool;
  let hashPassword;
  let server;
  let baseUrl;
  let ownerId;
  let cookie;

  test.before(async () => {
    ({ query, closePool } = await import('../lib/db.js'));
    ({ hashPassword } = await import('../lib/auth.js'));
    const router = (await import('../server/router.js')).default;

    await query(`DELETE FROM users WHERE email=$1`, [EMAIL]);
    const passwordHash = await hashPassword(PASSWORD);
    const user = await query(
      `INSERT INTO users(email,password_hash,display_name,role)
       VALUES ($1,$2,'Integration','owner') RETURNING id`,
      [EMAIL, passwordHash]
    );
    ownerId = user.rows[0].id;

    server = http.createServer(router);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  test.after(async () => {
    await query(`DELETE FROM users WHERE email=$1`, [EMAIL]);
    await closePool();
    await new Promise((resolve) => server.close(resolve));
  });

  async function api(path, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (options.body && !headers['content-type']) headers['content-type'] = 'application/json';
    if (cookie && options.auth !== false) headers.cookie = cookie;
    const response = await fetch(`${baseUrl}${path}`, { ...options, headers });
    const setCookie = response.headers.getSetCookie?.() || [];
    if (setCookie.length) cookie = setCookie.map((part) => part.split(';')[0]).join('; ');
    const body = await response.json().catch(() => ({}));
    return { status: response.status, body, headers: response.headers };
  }

  test('migrations created all core tables and recorded version', async () => {
    const tables = await query(`
      SELECT table_name FROM information_schema.tables
       WHERE table_schema='public' AND table_name IN
       ('tasks','time_entries','daily_plans','daily_reports','inbox_events',
        ('webhook_events'),'notifications','calendar_tokens','metric_snapshots')`);
    const names = tables.rows.map((row) => row.table_name);
    for (const name of ['tasks', 'time_entries', 'daily_plans', 'daily_reports', 'inbox_events', 'webhook_events']) {
      assert.ok(names.includes(name), `missing ${name}`);
    }
    const migrations = await query(`SELECT count(*)::int count, max(filename) latest FROM schema_migrations`);
    assert.ok(migrations.rows[0].count >= 5);
    assert.match(migrations.rows[0].latest, /0005/);
  });

  test('login rejects bad password, accepts owner cookie, and protects APIs', async () => {
    const unauthenticated = await api('/api/inbox', { auth: false });
    assert.equal(unauthenticated.status, 401);

    const bad = await api('/api/auth/login', {
      method: 'POST',
      auth: false,
      body: JSON.stringify({ email: EMAIL, password: 'wrong-password' })
    });
    assert.equal(bad.status, 401);

    const login = await api('/api/auth/login', {
      method: 'POST',
      auth: false,
      body: JSON.stringify({ email: EMAIL, password: PASSWORD })
    });
    assert.equal(login.status, 200);
    assert.match(cookie, /flowday_session=/);

    const me = await api('/api/auth/me');
    assert.equal(me.status, 200);
    assert.equal(me.body.user.email, EMAIL);
  });

  test('task sync persists markdown, checklist and recurrence metadata', async () => {
    const now = Date.now();
    const task = {
      id: 'integration-task-1',
      title: '集成测试任务',
      note: '验证同步',
      status: 'doing',
      priority: 'high',
      tags: ['test'],
      markdown: '## Note\nMARKER',
      checklist: [{ id: 'c1', text: 'item', done: true }],
      recurrenceRule: { frequency: 'daily', interval: 1, active: true },
      createdAt: now,
      updatedAt: now
    };

    const sync = await api('/api/tasks/sync', {
      method: 'POST',
      body: JSON.stringify({ tasks: [task], deletedIds: [] })
    });
    assert.equal(sync.status, 200);
    assert.equal(sync.body.upserted >= 1, true);

    const row = await query(
      `SELECT title, markdown, checklist, recurrence_rule FROM tasks WHERE id=$1 AND user_id=$2`,
      [task.id, ownerId]
    );
    assert.equal(row.rowCount, 1);
    assert.match(row.rows[0].markdown, /MARKER/);
    assert.equal(row.rows[0].checklist[0].text, 'item');
    assert.equal(row.rows[0].recurrence_rule.frequency, 'daily');
  });

  test('generic webhook delivery is idempotent and fingerprint aggregates', async () => {
    const secret = process.env.WEBHOOK_SECRET;
    const fingerprint = `integration-fp-${Date.now()}`;
    const payload = JSON.stringify({
      title: '集成 Webhook 告警',
      summary: 'same fingerprint',
      severity: 'error',
      fingerprint
    });
    const signature = crypto.createHmac('sha256', secret).update(payload).digest('hex');
    const delivery = `integration-delivery-${crypto.randomUUID()}`;

    const first = await fetch(`${baseUrl}/api/webhooks/generic`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-event-type': 'alert',
        'x-delivery-id': delivery,
        'x-event-fingerprint': fingerprint,
        'x-flowday-signature': signature
      },
      body: payload
    });
    assert.equal(first.status, 200);

    const replay = await fetch(`${baseUrl}/api/webhooks/generic`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-event-type': 'alert',
        'x-delivery-id': delivery,
        'x-event-fingerprint': fingerprint,
        'x-flowday-signature': signature
      },
      body: payload
    });
    const replayBody = await replay.json();
    assert.equal(replay.status, 200);
    assert.equal(replayBody.duplicate, true);

    const secondDelivery = `integration-delivery-${crypto.randomUUID()}`;
    const second = await fetch(`${baseUrl}/api/webhooks/generic`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-event-type': 'alert',
        'x-delivery-id': secondDelivery,
        'x-event-fingerprint': fingerprint,
        'x-flowday-signature': signature
      },
      body: payload
    });
    assert.equal(second.status, 200);

    const events = await query(
      `SELECT count(*)::int count, MAX(occurrence_count) occurrences
         FROM inbox_events WHERE user_id=$1 AND fingerprint=$2`,
      [ownerId, `generic:${fingerprint}`]
    );
    assert.equal(events.rows[0].count, 1);
    assert.equal(events.rows[0].occurrences, 2);

    const deliveries = await query(
      `SELECT count(*)::int count FROM webhook_events WHERE provider='generic' AND delivery_id=$1`,
      [delivery]
    );
    assert.equal(deliveries.rows[0].count, 1);
  });

  test('I-7 invalid webhook signatures store only truncated metadata, not full payload', async () => {
    const marker = `INVALID_RAW_MARKER_${Date.now()}`;
    const body = JSON.stringify({
      padding: 'x'.repeat(260),
      marker
    });
    const response = await fetch(`${baseUrl}/api/webhooks/generic`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-event-type': 'invalid_signature_test',
        'x-delivery-id': `invalid-${crypto.randomUUID()}`,
        'x-flowday-signature': 'deadbeef'
      },
      body
    });
    assert.equal(response.status, 401);

    const row = await query(
      `SELECT payload, headers FROM webhook_events
        WHERE provider='generic' AND event_type='invalid_signature_test'
        ORDER BY received_at DESC LIMIT 1`
    );
    assert.equal(row.rowCount, 1);
    assert.equal(row.rows[0].payload.bytes, Buffer.byteLength(body));
    assert.ok(row.rows[0].payload.bodySha256);
    assert.equal(JSON.stringify(row.rows[0].payload).includes(marker), false);
    assert.ok(row.rows[0].headers.ipHash);
  });

  test('daily report aggregates plan, time and task facts', async () => {
    const { shanghaiDate } = await import('../lib/day.js');
    const today = shanghaiDate();
    await query(
      `INSERT INTO daily_plans(user_id,plan_date,focus_task_ids,blocked,tomorrow)
       VALUES ($1,$2::date,$3::jsonb,'INTEGRATION_BLOCKER','INTEGRATION_TOMORROW')
       ON CONFLICT (user_id,plan_date) DO UPDATE SET blocked=EXCLUDED.blocked`,
      [ownerId, today, JSON.stringify(['integration-task-1'])]
    );
    await query(
      `INSERT INTO time_entries(task_id,user_id,started_at,ended_at,duration_minutes,note,source)
       VALUES ($1,$2,date_trunc('day', now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai' + interval '1 hour',
               date_trunc('day', now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai' + interval '1 hour 25 minute',
               25,'INTEGRATION_TIME','manual')`,
      ['integration-task-1', ownerId]
    );

    const { generateDailyReport } = await import('../lib/report-generator.js');
    const report = await generateDailyReport(ownerId, today);
    assert.match(report.contentMd, /集成测试任务/);
    assert.match(report.contentMd, /INTEGRATION_BLOCKER/);
    assert.match(report.contentMd, /25 分钟/);
    assert.equal(report.data.timeEntries >= 1, true);
  });

  test('cron sends reminder once, deduplicates, and processes recurring task', async () => {
    const reminder = await query(
      `INSERT INTO reminders(user_id,task_id,kind,remind_at,channel,payload,status)
       VALUES ($1,'integration-task-1','custom',now()-interval '1 minute','in_app',$2::jsonb,'pending')
       RETURNING id`,
      [ownerId, JSON.stringify({ title: 'INTEGRATION_REMINDER' })]
    );
    const reminderId = reminder.rows[0].id;

    const first = await fetch(`${baseUrl}/api/cron/reminders`, {
      headers: { authorization: `Bearer ${process.env.CRON_SECRET}` }
    });
    assert.equal(first.status, 200);
    const firstBody = await first.json();
    assert.equal(firstBody.sent >= 1, true);

    const second = await fetch(`${baseUrl}/api/cron/reminders`, {
      headers: { authorization: `Bearer ${process.env.CRON_SECRET}` }
    });
    const secondBody = await second.json();
    const detail = secondBody.details.find((item) => item.reminderId === reminderId);
    assert.equal(detail, undefined);

    const notifications = await query(
      `SELECT count(*)::int count FROM notifications WHERE reminder_id=$1`,
      [reminderId]
    );
    assert.equal(notifications.rows[0].count, 1);

    const now = Date.now();
    await api('/api/tasks/sync', {
      method: 'POST',
      body: JSON.stringify({
        tasks: [{
          id: 'integration-recurring',
          title: '周期任务',
          status: 'done',
          completedAt: now,
          dueDate: new Date().toISOString().slice(0, 10),
          recurrenceRule: { frequency: 'daily', interval: 1, active: true },
          createdAt: now,
          updatedAt: now
        }],
        deletedIds: []
      })
    });

    const { processRecurringTasks } = await import('../lib/recurring.js');
    const result = await processRecurringTasks(ownerId);
    assert.equal(result.generated.length >= 1, true);
    const again = await processRecurringTasks(ownerId);
    assert.equal(again.generated.length, 0);
  });

  test('I-1 stale full sync cannot resurrect a deleted task; restore wins', async () => {
    const id = 'integration-delete-guard';
    const updatedAt = Date.now();
    const task = {
      id,
      title: '删除版本守卫',
      status: 'todo',
      markdown: 'must survive stale sync',
      createdAt: updatedAt,
      updatedAt
    };

    const created = await api('/api/tasks/sync', {
      method: 'POST',
      body: JSON.stringify({ tasks: [task], deletedIds: [] })
    });
    assert.equal(created.status, 200);

    const deleted = await api('/api/tasks/sync', {
      method: 'POST',
      body: JSON.stringify({ summary: true, tasks: [], deletedIds: [id] })
    });
    assert.equal(deleted.status, 200);
    assert.equal(deleted.body.deleted >= 1, true);
    assert.equal((deleted.body.tasks || []).some((item) => item.id === id), false);

    const stale = await api('/api/tasks/sync', {
      method: 'POST',
      body: JSON.stringify({ summary: true, tasks: [task], deletedIds: [] })
    });
    assert.equal(stale.status, 200);
    assert.equal(stale.body.upserted, 0);
    assert.equal(stale.body.skipped >= 1, true);
    assert.equal((stale.body.tasks || []).some((item) => item.id === id), false);

    const afterStale = await query(
      `SELECT deleted_at, markdown FROM tasks WHERE id=$1 AND user_id=$2`,
      [id, ownerId]
    );
    assert.ok(afterStale.rows[0].deleted_at);
    assert.match(afterStale.rows[0].markdown, /must survive/);

    const list = await api('/api/tasks/sync?summary=1');
    assert.equal(list.status, 200);
    assert.equal((list.body.tasks || []).some((item) => item.id === id), false);

    const restored = await api('/api/trash', {
      method: 'POST',
      body: JSON.stringify({ action: 'restore', ids: [id] })
    });
    assert.equal(restored.status, 200);
    assert.equal(restored.body.restored, 1);

    const staleAfterRestore = await api('/api/tasks/sync', {
      method: 'POST',
      body: JSON.stringify({ summary: true, tasks: [task], deletedIds: [] })
    });
    assert.equal(staleAfterRestore.status, 200);
    const restoredRow = await query(
      `SELECT deleted_at FROM tasks WHERE id=$1 AND user_id=$2`,
      [id, ownerId]
    );
    assert.equal(restoredRow.rows[0].deleted_at, null);
  });

  test('I-9 summary sync omits large fields but detail endpoint returns them and omitted fields are preserved', async () => {
    const id = 'integration-summary-detail';
    const updatedAt = Date.now();
    const task = {
      id,
      title: '摘要同步',
      status: 'doing',
      markdown: '## LONG_DETAIL_MARKER',
      checklist: [{ id: 'c', text: 'CHECK_DETAIL', done: false }],
      createdAt: updatedAt,
      updatedAt
    };

    const saved = await api('/api/tasks/sync', {
      method: 'POST',
      body: JSON.stringify({ tasks: [task], deletedIds: [] })
    });
    assert.equal(saved.status, 200);

    const summary = await api('/api/tasks/sync', {
      method: 'POST',
      body: JSON.stringify({ summary: true, tasks: [], deletedIds: [] })
    });
    const summaryTask = summary.body.tasks.find((item) => item.id === id);
    assert.ok(summaryTask);
    assert.equal(Object.prototype.hasOwnProperty.call(summaryTask, 'markdown'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(summaryTask, 'checklist'), false);
    assert.equal(summaryTask.hasMarkdown, true);

    const detail = await api(`/api/tasks/detail?id=${encodeURIComponent(id)}`);
    assert.equal(detail.status, 200);
    assert.match(detail.body.task.markdown, /LONG_DETAIL_MARKER/);
    assert.equal(detail.body.task.checklist[0].text, 'CHECK_DETAIL');

    const omitted = await api('/api/tasks/sync', {
      method: 'POST',
      body: JSON.stringify({
        summary: true,
        tasks: [{ id, title: task.title, status: task.status, createdAt: updatedAt, updatedAt }],
        deletedIds: []
      })
    });
    assert.equal(omitted.status, 200);
    const row = await query(`SELECT markdown FROM tasks WHERE id=$1`, [id]);
    assert.match(row.rows[0].markdown, /LONG_DETAIL_MARKER/);
  });

  test('I-2 daily report only counts issues, CI and deployments inside Shanghai day window', async () => {
    const { shanghaiDate, dayBounds } = await import('../lib/day.js');
    const { generateDailyReport } = await import('../lib/report-generator.js');
    const today = shanghaiDate();
    const { start, end } = dayBounds(today);

    async function objectWithLink({ objectType, externalId, title, when, provider = 'github' }) {
      const objectId = crypto.randomUUID();
      await query(
        `INSERT INTO external_objects
           (id,user_id,provider,object_type,external_id,number,title,state,url,external_updated_at,last_synced_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'open',$8,$9,$9)`,
        [objectId, ownerId, provider, objectType, externalId.slice(0, 40),
          Math.abs(hashCode(externalId)) % 100000, title, `https://example.test/${externalId}`, when]
      );
      await query(
        `INSERT INTO task_external_links(task_id,external_object_id,relation)
         VALUES ('integration-task-1',$1,'related')`,
        [objectId]
      );
      return objectId;
    }

    const oldWhen = new Date(start.getTime() - 2 * 86_400_000);
    const inWhen = new Date(start.getTime() + 3_600_000);

    const oldIssue = await objectWithLink({
      objectType: 'issue', externalId: `old-issue-${Date.now()}`, title: 'OLD_ISSUE_SHOULD_NOT_APPEAR', when: oldWhen
    });
    const newIssue = await objectWithLink({
      objectType: 'issue', externalId: `new-issue-${Date.now()}`, title: 'IN_WINDOW_ISSUE_MARKER', when: inWhen
    });

    const oldCheckObject = await objectWithLink({
      objectType: 'check_run', externalId: `old-check-${Date.now()}`, title: 'OLD_CHECK', when: oldWhen
    });
    await query(
      `INSERT INTO ci_checks(external_object_id,check_name,status,conclusion,details_url,completed_at)
       VALUES ($1,'OLD_CI_SHOULD_NOT_APPEAR','completed','failure',$2,$3)`,
      [oldCheckObject, 'https://example.test/old-ci', oldWhen]
    );
    const newCheckObject = await objectWithLink({
      objectType: 'check_run', externalId: `new-check-${Date.now()}`, title: 'NEW_CHECK', when: inWhen
    });
    await query(
      `INSERT INTO ci_checks(external_object_id,check_name,status,conclusion,details_url,completed_at)
       VALUES ($1,'IN_WINDOW_CI_MARKER','completed','success',$2,$3)`,
      [newCheckObject, 'https://example.test/new-ci', inWhen]
    );

    const oldDeployObject = await objectWithLink({
      objectType: 'deployment', provider: 'vercel', externalId: `old-deploy-${Date.now()}`,
      title: 'OLD_DEPLOY_OBJECT', when: oldWhen
    });
    await query(
      `INSERT INTO deployments(external_object_id,deployment_id,environment,state,commit_sha,created_at_external)
       VALUES ($1,$2,'production','READY',$3,$4)`,
      [oldDeployObject, `old-dep-${crypto.randomUUID()}`, 'olddeploysha0000000000000000000000000001', oldWhen]
    );
    const newDeployObject = await objectWithLink({
      objectType: 'deployment', provider: 'vercel', externalId: `new-deploy-${Date.now()}`,
      title: 'NEW_DEPLOY_OBJECT', when: inWhen
    });
    await query(
      `INSERT INTO deployments(external_object_id,deployment_id,environment,state,commit_sha,created_at_external)
       VALUES ($1,$2,'production','READY',$3,$4)`,
      [newDeployObject, `new-dep-${crypto.randomUUID()}`, 'innewwindowsha0000000000000000000000001', inWhen]
    );

    const report = await generateDailyReport(ownerId, today);
    assert.match(report.contentMd, /IN_WINDOW_ISSUE_MARKER/);
    assert.match(report.contentMd, /IN_WINDOW_CI_MARKER/);
    assert.match(report.contentMd, /inneww/);
    assert.doesNotMatch(report.contentMd, /OLD_ISSUE_SHOULD_NOT_APPEAR/);
    assert.doesNotMatch(report.contentMd, /OLD_CI_SHOULD_NOT_APPEAR/);
    assert.doesNotMatch(report.contentMd, /olddep/);
    assert.equal(report.data.issues >= 1, true);
    assert.equal(report.data.checks >= 1, true);
    assert.equal(report.data.deployments >= 1, true);
    assert.ok(start < end);
  });

  test('I-4 attachment filename and extracted text are searchable', async () => {
    const attachmentId = crypto.randomUUID();
    await query(
      `INSERT INTO attachments
         (id,task_id,user_id,storage_provider,pathname,url,filename,mime_type,search_text)
       VALUES ($1,'integration-task-1',$2,'test',$3,$4,$5,'text/plain',$6)`,
      [
        attachmentId,
        ownerId,
        `${ownerId}/integration-search.txt`,
        `https://example.test/${attachmentId}`,
        'UNIQUE_FILENAME_ZEPHYR.txt',
        'body with UNIQUE_CONTENT_QUUX'
      ]
    );

    const byFilename = await api(`/api/tasks/search?q=${encodeURIComponent('UNIQUE_FILENAME_ZEPHYR')}`);
    assert.equal(byFilename.status, 200);
    const filenameTask = byFilename.body.tasks.find((task) => task.id === 'integration-task-1');
    assert.ok(filenameTask);
    assert.equal(Object.prototype.hasOwnProperty.call(filenameTask, 'markdown'), false);

    const byContent = await api(`/api/tasks/search?q=${encodeURIComponent('UNIQUE_CONTENT_QUUX')}`);
    assert.equal(byContent.status, 200);
    assert.ok(byContent.body.tasks.some((task) => task.id === 'integration-task-1'));
  });

  test('I-5 import restores deletion state, reminders and notifications and skips deleted attachments', async () => {
    const stamp = Date.now();
    const taskId = `i5-import-task-${stamp}`;
    const reminderId = crypto.randomUUID();
    const notificationId = crypto.randomUUID();
    const dedupeKey = `i5-dedupe-${stamp}`;
    const externalObjectId = crypto.randomUUID();
    const activeAttachmentId = crypto.randomUUID();
    const inboxFingerprint = `i5-inbox-${stamp}`;

    const importData = {
          tasks: [{
            id: taskId,
            title: 'I5_IMPORTED_DELETED_TASK',
            status: 'todo',
            createdAt: new Date(stamp).toISOString(),
            updatedAt: new Date(stamp).toISOString(),
            deleted_at: new Date(stamp + 1000).toISOString()
          }, {
            id: `${taskId}-active`,
            title: 'I5_IMPORTED_ACTIVE_TASK',
            status: 'doing',
            createdAt: new Date(stamp).toISOString(),
            updatedAt: new Date(stamp).toISOString()
          }],
          reminders: [{
            id: reminderId,
            task_id: taskId,
            kind: 'custom',
            remind_at: new Date(stamp - 1000).toISOString(),
            status: 'pending',
            channel: 'in_app',
            payload: { title: 'I5_IMPORTED_REMINDER' }
          }],
          notifications: [{
            id: notificationId,
            reminder_id: reminderId,
            channel: 'in_app',
            title: 'I5_IMPORTED_NOTIFICATION',
            body: 'restored',
            status: 'sent',
            dedupe_key: dedupeKey,
            created_at: new Date(stamp).toISOString()
          }],
          attachments: [{
            id: crypto.randomUUID(),
            task_id: taskId,
            filename: 'I5_DELETED_ATTACHMENT.txt',
            mime_type: 'text/plain',
            size_bytes: 10,
            pathname: 'deleted/path.txt',
            url: 'https://example.test/deleted.txt',
            deleted_at: new Date(stamp).toISOString()
          }, {
            id: activeAttachmentId,
            task_id: taskId,
            filename: 'I5_ACTIVE_ATTACHMENT.txt',
            mime_type: 'text/plain',
            size_bytes: 11,
            pathname: 'active/path.txt',
            url: 'https://example.test/active.txt',
            search_text: 'I5_ATTACHMENT_SEARCH_TEXT',
            created_at: new Date(stamp).toISOString()
          }],
          dailyReports: [{
            report_date: '2099-01-02',
            content_md: `[任务链接](/?task=${taskId})`,
            generated_data: { taskIds: [taskId], focusTaskIds: [taskId], count: 1 },
            edited: false,
            created_at: new Date(stamp).toISOString()
          }],
          externalObjects: [{
            id: externalObjectId,
            provider: 'github',
            object_type: 'issue',
            external_id: `i5-issue-${stamp}`,
            title: 'I5_IMPORTED_ISSUE',
            state: 'open',
            url: 'https://example.test/i5'
          }],
          taskExternalLinks: [{
            task_id: taskId,
            external_object_id: externalObjectId,
            relation: 'related'
          }],
          inboxEvents: [{
            id: crypto.randomUUID(),
            fingerprint: inboxFingerprint,
            source: 'generic',
            event_type: 'test',
            title: 'I5_IMPORTED_INBOX',
            summary: '',
            task_id: taskId,
            created_at: new Date(stamp).toISOString()
          }]
    };

    const response = await api('/api/data/import', {
      method: 'POST',
      body: JSON.stringify({ mode: 'merge', data: importData })
    });

    assert.equal(response.status, 200);
    assert.equal(response.body.counts.tasksDeletedState >= 1, true);
    assert.equal(response.body.counts.reminders, 1);
    assert.equal(response.body.counts.notifications, 1);
    assert.equal(response.body.counts.attachmentsSkippedDeleted, 1);
    assert.equal(response.body.counts.attachments, 1);
    assert.equal(response.body.counts.links, 1);
    assert.equal(response.body.counts.inboxEvents, 1);

    const task = await query(
      `SELECT id, deleted_at FROM tasks WHERE user_id=$1 AND title='I5_IMPORTED_DELETED_TASK'`,
      [ownerId]
    );
    assert.equal(task.rowCount, 1);
    assert.ok(task.rows[0].deleted_at);

    const reminder = await query(
      `SELECT r.id FROM reminders r JOIN tasks t ON t.id=r.task_id
        WHERE r.user_id=$1 AND t.title='I5_IMPORTED_DELETED_TASK'
          AND r.payload->>'title'='I5_IMPORTED_REMINDER'`,
      [ownerId]
    );
    assert.equal(reminder.rowCount, 1);

    const notification = await query(
      `SELECT id, dedupe_key FROM notifications
        WHERE user_id=$1 AND dedupe_key=$2`,
      [ownerId, `import:${ownerId}:${dedupeKey}`]
    );
    assert.equal(notification.rowCount, 1);

    const importedReport = await query(
      `SELECT content_md, generated_data FROM daily_reports
        WHERE user_id=$1 AND report_date='2099-01-02'`,
      [ownerId]
    );
    assert.equal(importedReport.rowCount, 1);
    const mappedTaskId = task.rows[0].id;
    assert.match(importedReport.rows[0].content_md, new RegExp(`task=${mappedTaskId}`));
    assert.doesNotMatch(importedReport.rows[0].content_md, new RegExp(`task=${taskId}(?![\\w-])`));
    assert.deepEqual(importedReport.rows[0].generated_data.taskIds, [mappedTaskId]);
    assert.deepEqual(importedReport.rows[0].generated_data.focusTaskIds, [mappedTaskId]);

    const importedAttachment = await query(
      `SELECT search_text FROM attachments WHERE user_id=$1 AND filename='I5_ACTIVE_ATTACHMENT.txt'`,
      [ownerId]
    );
    assert.equal(importedAttachment.rowCount, 1);
    assert.equal(importedAttachment.rows[0].search_text, 'I5_ATTACHMENT_SEARCH_TEXT');

    const secondMerge = await api('/api/data/import', {
      method: 'POST',
      body: JSON.stringify({ mode: 'merge', data: importData })
    });
    assert.equal(secondMerge.status, 200);
    assert.equal(secondMerge.body.counts.reminders, 0);
    assert.equal(secondMerge.body.counts.notifications, 0);
    assert.equal(secondMerge.body.counts.links, 0);
    assert.equal(secondMerge.body.counts.inboxEvents, 0);

    // Replace mode must clean child tables without assuming user_id on links.
    const replace = await api('/api/data/import', {
      method: 'POST',
      body: JSON.stringify({ mode: 'replace', confirm: true, data: importData })
    });
    assert.equal(replace.status, 200);
    assert.equal(replace.body.counts.tasksDeletedState >= 1, true);

    const totalTasks = await query(`SELECT count(*)::int count FROM tasks WHERE user_id=$1`, [ownerId]);
    assert.equal(totalTasks.rows[0].count, 2);

    // The corrected browser reloads summary IDs and echoes those, not old IDs.
    const cloud = await api('/api/tasks/sync?summary=1');
    assert.equal(cloud.status, 200);
    assert.equal((cloud.body.tasks || []).length, 1);
    const echo = await api('/api/tasks/sync', {
      method: 'POST',
      body: JSON.stringify({ summary: true, tasks: cloud.body.tasks, deletedIds: [] })
    });
    assert.equal(echo.status, 200);
    assert.equal((echo.body.tasks || []).length, 1);
    const afterEcho = await query(`SELECT count(*)::int count FROM tasks WHERE user_id=$1`, [ownerId]);
    assert.equal(afterEcho.rows[0].count, 2);
  });

  test('I-10 daily focus rejects more than five tasks', async () => {
    const response = await api('/api/daily-plan', {
      method: 'POST',
      body: JSON.stringify({
        date: new Date().toISOString().slice(0, 10),
        focusTaskIds: ['a', 'b', 'c', 'd', 'e', 'f']
      })
    });
    assert.equal(response.status, 400);
    assert.equal(response.body.error.code, 'TOO_MANY_FOCUS_TASKS');
  });

  test('I-11 concurrent notification creation uses one dedupe row', async () => {
    const { createOrRetryNotification } = await import('../lib/notifications.js');
    const { withTransaction } = await import('../lib/db.js');
    const dedupeKey = `i11-concurrent-${crypto.randomUUID()}`;
    const results = await Promise.all([
      withTransaction((client) => createOrRetryNotification(client, {
        userId: ownerId, channel: 'in_app', title: 'I11', dedupeKey
      })),
      withTransaction((client) => createOrRetryNotification(client, {
        userId: ownerId, channel: 'in_app', title: 'I11', dedupeKey
      }))
    ]);
    assert.equal(results.length, 2);
    const rows = await query(
      `SELECT count(*)::int count FROM notifications WHERE user_id=$1 AND dedupe_key=$2`,
      [ownerId, dedupeKey]
    );
    assert.equal(rows.rows[0].count, 1);
  });

  test('I-3 capture parses relative due date using Shanghai calendar day', async () => {
    const { hashToken } = await import('../lib/auth.js');
    const rawToken = `fdt_${crypto.randomBytes(24).toString('hex')}`;
    await query(
      `INSERT INTO api_tokens(user_id,name,token_hash,prefix)
       VALUES ($1,'integration-capture',$2,$3)`,
      [ownerId, hashToken(rawToken), rawToken.slice(0, 12)]
    );

    const { shanghaiDate, dayBounds } = await import('../lib/day.js');
    const expected = shanghaiDate(dayBounds(shanghaiDate()).end);

    const response = await fetch(`${baseUrl}/api/capture`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${rawToken}`
      },
      body: JSON.stringify({ text: '截止:明天 验证上海时区' })
    });
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.equal(body.task.dueDate, expected);
  });

  test('M1 encrypted push settings deliver test/report/reminder events idempotently', async (t) => {
    const received = [];
    const receiver = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => { raw += chunk; });
      req.on('end', () => {
        received.push({ url: req.url, body: raw });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ code: 0 }));
      });
    });
    await new Promise((resolve) => receiver.listen(0, '127.0.0.1', resolve));
    const receiverPort = receiver.address().port;
    const destination = `http://127.0.0.1:${receiverPort}/hook/secret-path-token?token=query-secret`;

    t.after(async () => {
      await new Promise((resolve) => receiver.close(resolve));
      await query(`DELETE FROM notification_settings WHERE user_id=$1`, [ownerId]);
    });

    const unauth = await fetch(`${baseUrl}/api/settings/notifications`);
    assert.equal(unauth.status, 401);

    const save = await api('/api/settings/notifications', {
      method: 'PUT',
      body: JSON.stringify({
        channels: [{
          type: 'webhook',
          name: 'M1 Test Hook',
          destination,
          events: ['reminder.due', 'report.daily']
        }]
      })
    });
    assert.equal(save.status, 200);
    const channelId = save.body.channels[0].id;

    const encryptedRow = await query(
      `SELECT encrypted_config FROM notification_settings WHERE user_id=$1`,
      [ownerId]
    );
    assert.match(encryptedRow.rows[0].encrypted_config, /^v1\./);
    assert.equal(encryptedRow.rows[0].encrypted_config.includes('secret-path-token'), false);
    assert.equal(encryptedRow.rows[0].encrypted_config.includes('query-secret'), false);

    const settings = await api('/api/settings/notifications');
    assert.equal(settings.status, 200);
    assert.equal(settings.body.channels[0].destinationConfigured, true);
    assert.match(settings.body.channels[0].destinationMasked, /127\.0\.0\.1/);
    assert.doesNotMatch(settings.body.channels[0].destinationMasked, /secret-path-token/);
    assert.doesNotMatch(settings.body.channels[0].destinationMasked, /query-secret/);

    const testMessage = await api('/api/settings/notifications', {
      method: 'POST',
      body: JSON.stringify({ action: 'test', channelId })
    });
    assert.equal(testMessage.status, 200);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(received.length, 1);
    assert.match(received[0].body, /Flowday 通知测试/);

    const cronSecret = process.env.CRON_SECRET;
    const reportDate = '2099-01-03';
    const reportCron = await fetch(
      `${baseUrl}/api/cron/daily-report?date=${reportDate}`,
      { headers: { authorization: `Bearer ${cronSecret}` } }
    );
    assert.equal(reportCron.status, 200);
    const reportBody = await reportCron.json();
    assert.equal(reportBody.push.channels >= 1, true);
    assert.equal(reportBody.push.failed, 0);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const afterFirstReport = received.length;
    assert.ok(received.some((item) => item.body.includes('日报已生成')));

    const reportCronRetry = await fetch(
      `${baseUrl}/api/cron/daily-report?date=${reportDate}`,
      { headers: { authorization: `Bearer ${cronSecret}` } }
    );
    assert.equal(reportCronRetry.status, 200);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(received.length, afterFirstReport);

    const reportNotifications = await query(
      `SELECT count(*)::int count FROM notifications
        WHERE user_id=$1 AND dedupe_key LIKE $2`,
      [ownerId, `daily-report:${ownerId}:${reportDate}:%`]
    );
    assert.equal(reportNotifications.rows[0].count, 1);

    const reminderId = crypto.randomUUID();
    await query(
      `INSERT INTO reminders (id,user_id,task_id,kind,remind_at,status,channel,payload)
       VALUES ($1,$2,NULL,'custom',now()-interval '5 minute','pending','in_app',$3::jsonb)`,
      [reminderId, ownerId, JSON.stringify({ title: 'M1_REMINDER_MARKER', note: 'push me' })]
    );
    const reminderCron = await fetch(`${baseUrl}/api/cron/reminders`, {
      headers: { authorization: `Bearer ${cronSecret}` }
    });
    assert.equal([200, 207].includes(reminderCron.status), true);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.ok(received.some((item) => item.body.includes('M1_REMINDER_MARKER')));

    // Turning report.daily off must stop report fan-out for a new date.
    const disabled = await api('/api/settings/notifications', {
      method: 'PUT',
      body: JSON.stringify({
        channels: [{
          id: channelId,
          type: 'webhook',
          name: 'M1 Test Hook',
          events: ['reminder.due']
        }]
      })
    });
    assert.equal(disabled.status, 200);

    const mutedDate = '2099-01-04';
    const mutedCron = await fetch(
      `${baseUrl}/api/cron/daily-report?date=${mutedDate}`,
      { headers: { authorization: `Bearer ${cronSecret}` } }
    );
    const mutedBody = await mutedCron.json();
    assert.equal(mutedCron.status, 200);
    assert.equal(mutedBody.push.channels, 0);
  });
});

function hashCode(value) {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = ((hash << 5) - hash + value.charCodeAt(index)) | 0;
  }
  return hash;
}
