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
    assert.ok(migrations.rows[0].count >= 3);
    assert.match(migrations.rows[0].latest, /0003/);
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
    const secret = process.env.APP_SECRET;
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
});
