(() => {
  'use strict';

  const state = { tab: 'notifications', notifications: [], reminders: [], recurring: [] };
  let dialog;
  let body;
  let badgeTimer;

  function escapeHtml(value) {
    return String(value ?? '')
      .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
  }

  function tasks() {
    return (window.FlowdayBoardActions?.getTasks?.() || []).filter((task) => !task.archived);
  }

  async function request(path, options = {}) {
    const response = await fetch(path, {
      credentials: 'same-origin',
      ...options,
      headers: options.body ? { 'content-type': 'application/json' } : undefined
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data?.error?.message || `请求失败（${response.status}）`);
    return data;
  }

  function setMessage(text, tone = 'muted') {
    const el = dialog?.querySelector('#reminderMessage');
    if (!el) return;
    el.textContent = text || '';
    el.dataset.tone = tone;
  }

  function taskOptions(selectedId = '') {
    return tasks().map((task) =>
      `<option value="${escapeHtml(task.id)}"${task.id === selectedId ? ' selected' : ''}>${escapeHtml(task.title)}</option>`
    ).join('');
  }

  function dateTimeLocalDefault() {
    const date = new Date(Date.now() + 60 * 60 * 1000);
    date.setMinutes(0, 0, 0);
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  async function refreshBadge() {
    try {
      const data = await request('/api/notifications');
      const count = data.unread || 0;
      const badge = document.querySelector('#reminderCount');
      const button = document.querySelector('#reminderButton');
      if (badge) {
        badge.textContent = count > 99 ? '99+' : String(count);
        badge.hidden = count === 0;
      }
      button?.classList.toggle('has-unread', count > 0);
      if (dialog?.open && state.tab === 'notifications') {
        state.notifications = data.notifications || [];
        renderNotifications();
      }
    } catch {
      // 未登录时静默。
    }
  }

  function buildDialog() {
    dialog = document.createElement('dialog');
    dialog.className = 'daily-dialog reminder-dialog';
    dialog.id = 'reminderDialog';
    dialog.innerHTML = `
      <div class="daily-shell">
        <header class="daily-header">
          <div>
            <span class="daily-kicker">REMINDERS · CALENDAR</span>
            <h2>提醒与周期任务</h2>
          </div>
          <button type="button" class="daily-close" id="reminderClose" aria-label="关闭">×</button>
        </header>
        <div class="daily-datebar">
          <div class="daily-tabs">
            <button type="button" class="daily-tab active" data-tab="notifications">通知</button>
            <button type="button" class="daily-tab" data-tab="reminders">提醒规则</button>
            <button type="button" class="daily-tab" data-tab="recurring">周期任务</button>
            <button type="button" class="daily-tab" data-tab="calendar">日历订阅</button>
          </div>
        </div>
        <p class="daily-message" id="reminderMessage" aria-live="polite"></p>
        <div class="daily-body" id="reminderBody"></div>
        <footer class="daily-footer">应用打开时会拉取最新通知；Cron 每天扫描到期提醒。Webhook 失败会保留 failed 状态并在后续扫描重试。</footer>
      </div>`;
    document.body.append(dialog);
    body = dialog.querySelector('#reminderBody');
    dialog.querySelector('#reminderClose').addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
    dialog.querySelector('.daily-tabs').addEventListener('click', (event) => {
      const tab = event.target.closest('[data-tab]');
      if (!tab) return;
      state.tab = tab.dataset.tab;
      dialog.querySelectorAll('.daily-tab').forEach((el) => el.classList.toggle('active', el === tab));
      loadTab();
    });
  }

  async function loadTab() {
    if (state.tab === 'notifications') await loadNotifications();
    if (state.tab === 'reminders') await loadReminders();
    if (state.tab === 'recurring') await loadRecurring();
    if (state.tab === 'calendar') renderCalendar();
  }

  async function loadNotifications() {
    setMessage('加载通知…');
    const data = await request('/api/notifications');
    state.notifications = data.notifications || [];
    renderNotifications();
    setMessage(data.unread ? `${data.unread} 条待处理通知` : '所有通知均已读');
  }

  function renderNotifications() {
    if (!state.notifications.length) {
      body.innerHTML = '<div class="reminder-empty">还没有通知。到期提醒和 Webhook 投递结果会出现在这里。</div>';
      return;
    }

    body.innerHTML = `<ul class="notification-list">${state.notifications.map((n) => `
      <li class="notification-item status-${escapeHtml(n.status)}" data-id="${n.id}">
        <div class="notification-main">
          <div class="notification-top">
            <span class="notification-channel">${escapeHtml(n.channel)}</span>
            <time>${new Date(n.createdAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</time>
            <span class="notification-status">${({ sent: '未读', pending: '待发送', failed: '发送失败', read: '已读' })[n.status] || n.status}</span>
          </div>
          <h3>${escapeHtml(n.title)}</h3>
          ${n.body ? `<p>${escapeHtml(n.body)}</p>` : ''}
          ${n.error ? `<p class="notification-error">${escapeHtml(n.error)}</p>` : ''}
        </div>
        <div class="notification-actions">
          ${n.taskId ? `<button type="button" data-open-task="${escapeHtml(n.taskId)}">打开任务</button>` : ''}
          ${n.taskId ? `<button type="button" class="primary" data-complete-task="${escapeHtml(n.taskId)}">完成任务</button>` : ''}
          <button type="button" data-snooze="60">延后 1 小时</button>
          <button type="button" data-read>已知晓</button>
        </div>
      </li>`).join('')}</ul>`;

    body.querySelectorAll('.notification-item').forEach((item) => {
      const id = item.dataset.id;
      item.querySelector('[data-read]').addEventListener('click', async () => {
        await request('/api/notifications', { method: 'POST', body: JSON.stringify({ id, action: 'read' }) });
        await loadNotifications(); refreshBadge();
      });
      item.querySelector('[data-snooze]').addEventListener('click', async () => {
        await request('/api/notifications', { method: 'POST', body: JSON.stringify({ id, action: 'snooze', minutes: 60 }) });
        setMessage('已延后 1 小时。', 'success');
        await loadNotifications(); refreshBadge();
      });
      item.querySelector('[data-complete-task]')?.addEventListener('click', async (event) => {
        event.target.disabled = true;
        await request('/api/notifications', { method: 'POST', body: JSON.stringify({ id, action: 'complete-task' }) });
        await window.FlowdayBoard?.syncNow?.();
        await loadNotifications(); refreshBadge();
      });
      item.querySelector('[data-open-task]')?.addEventListener('click', () => {
        const taskId = item.querySelector('[data-open-task]').dataset.openTask;
        dialog.close();
        window.FlowdayBoardActions?.openEdit?.(taskId);
      });
    });
  }

  async function loadReminders() {
    setMessage('加载提醒规则…');
    const data = await request('/api/reminders');
    state.reminders = data.reminders || [];
    renderReminders();
    setMessage('');
  }

  function renderReminders() {
    body.innerHTML = `
      <section class="reminder-create card-soft">
        <h3>新建提醒</h3>
        <div class="form-grid">
          <select id="reminderTask">${taskOptions()}</select>
          <input type="datetime-local" id="reminderTime" value="${dateTimeLocalDefault()}">
          <select id="reminderChannel">
            <option value="in_app">应用内通知</option>
            <option value="webhook">Webhook</option>
          </select>
          <input type="url" id="reminderWebhook" placeholder="https://example.com/hook（Webhook 时填写）" hidden>
          <input type="text" id="reminderNote" maxlength="500" placeholder="提醒备注（可选）">
          <button type="button" class="primary" id="createReminder">创建提醒</button>
        </div>
      </section>
      <ul class="reminder-list">
        ${state.reminders.map((r) => `
          <li data-id="${r.id}" class="reminder-row status-${escapeHtml(r.status)}">
            <div>
              <strong>${escapeHtml(r.payload?.title || r.taskTitle || r.kind)}</strong>
              <span>${new Date(r.snoozedUntil || r.remindAt).toLocaleString('zh-CN')} · ${r.channel === 'webhook' ? 'Webhook' : '应用内'} · ${({ pending: '待发送', sent: '已发送', snoozed: '已延后', cancelled: '已取消' })[r.status] || r.status}</span>
            </div>
            ${['pending', 'snoozed'].includes(r.status) ? `
              <button type="button" data-snooze-id="${r.id}">延后 1h</button>
              <button type="button" class="text-danger" data-cancel-id="${r.id}">取消</button>` : ''}
          </li>`).join('') || '<li class="reminder-empty">暂无提醒规则。</li>'}
      </ul>`;

    const channel = body.querySelector('#reminderChannel');
    channel.addEventListener('change', () => {
      body.querySelector('#reminderWebhook').hidden = channel.value !== 'webhook';
    });

    body.querySelector('#createReminder').addEventListener('click', async (event) => {
      const payload = {
        taskId: body.querySelector('#reminderTask').value,
        remindAt: new Date(body.querySelector('#reminderTime').value).toISOString(),
        channel: channel.value,
        destination: body.querySelector('#reminderWebhook').value.trim(),
        note: body.querySelector('#reminderNote').value,
        kind: 'custom',
        title: body.querySelector('#reminderNote').value || 'Flowday 任务提醒'
      };
      event.target.disabled = true;
      try {
        await request('/api/reminders', { method: 'POST', body: JSON.stringify(payload) });
        await loadReminders();
        setMessage('提醒已创建。', 'success');
      } catch (error) {
        event.target.disabled = false;
        setMessage(error.message, 'error');
      }
    });

    body.querySelectorAll('[data-snooze-id]').forEach((button) => button.addEventListener('click', async () => {
      await request(`/api/reminders/item?id=${button.dataset.snoozeId}`, {
        method: 'PATCH', body: JSON.stringify({ action: 'snooze', minutes: 60 })
      });
      await loadReminders();
    }));
    body.querySelectorAll('[data-cancel-id]').forEach((button) => button.addEventListener('click', async () => {
      await request(`/api/reminders/item?id=${button.dataset.cancelId}`, {
        method: 'PATCH', body: JSON.stringify({ action: 'cancel' })
      });
      await loadReminders();
    }));
  }

  async function loadRecurring() {
    setMessage('加载周期任务…');
    const data = await request('/api/recurring');
    state.recurring = data.tasks || [];
    renderRecurring();
    setMessage('完成当前周期任务后，Cron 或手动扫描会生成下一期。');
  }

  function renderRecurring() {
    body.innerHTML = `
      <section class="reminder-create card-soft">
        <h3>设置周期规则</h3>
        <div class="form-grid recurring-grid">
          <select id="recurringTask">${taskOptions()}</select>
          <select id="recurringFrequency"><option value="daily">每天</option><option value="weekly">每周</option></select>
          <label>间隔 <input type="number" id="recurringInterval" min="1" max="52" value="1"></label>
          <button type="button" class="primary" id="saveRecurring">保存规则</button>
          <button type="button" id="processRecurring">立即检查并生成下一期</button>
        </div>
      </section>
      <ul class="recurring-list">
        ${state.recurring.map((task) => {
          const rule = task.recurrence_rule || {};
          return `<li data-id="${task.id}" class="${rule.active === false ? 'inactive' : ''}">
            <div><strong>${escapeHtml(task.title)}</strong>
              <span>${rule.frequency === 'weekly' ? `每 ${rule.interval || 1} 周` : `每 ${rule.interval || 1} 天`} · ${rule.active === false ? '已停用' : '启用中'} · 当前状态 ${task.status}</span>
            </div>
            <button type="button" data-toggle-recurring="${task.id}" data-active="${rule.active === false ? '1' : '0'}">${rule.active === false ? '启用' : '停用'}</button>
          </li>`;
        }).join('') || '<li class="reminder-empty">还没有周期任务。</li>'}
      </ul>`;

    async function saveRule(taskId, frequency, interval, active = true) {
      await request('/api/recurring', {
        method: 'POST',
        body: JSON.stringify({ taskId, frequency, interval: Number(interval) || 1, active })
      });
      await window.FlowdayBoard?.syncNow?.();
      await loadRecurring();
    }

    body.querySelector('#saveRecurring').addEventListener('click', async (event) => {
      event.target.disabled = true;
      try {
        await saveRule(
          body.querySelector('#recurringTask').value,
          body.querySelector('#recurringFrequency').value,
          body.querySelector('#recurringInterval').value
        );
        setMessage('周期规则已保存。', 'success');
      } catch (error) {
        event.target.disabled = false;
        setMessage(error.message, 'error');
      }
    });

    body.querySelector('#processRecurring').addEventListener('click', async (event) => {
      event.target.disabled = true;
      const result = await request('/api/recurring', { method: 'POST', body: JSON.stringify({ action: 'process' }) });
      await window.FlowdayBoard?.syncNow?.();
      await loadRecurring();
      setMessage(`扫描 ${result.candidates} 项，生成 ${result.generated?.length || 0} 个下一期任务。`, 'success');
    });

    body.querySelectorAll('[data-toggle-recurring]').forEach((button) => button.addEventListener('click', async () => {
      const taskId = button.dataset.toggleRecurring;
      const task = state.recurring.find((item) => item.id === taskId);
      const rule = task.recurrence_rule || { frequency: 'daily', interval: 1 };
      await saveRule(taskId, rule.frequency, rule.interval, button.dataset.active === '1');
    }));
  }

  function renderCalendar(feedUrl = '') {
    body.innerHTML = `
      <section class="card-soft calendar-box">
        <h3>iCalendar 订阅</h3>
        <p>日历地址包含私密 Token。重置后旧地址立即失效；可随时吊销。</p>
        ${feedUrl ? `<label class="calendar-url">订阅地址
          <input type="text" readonly value="${escapeHtml(feedUrl)}" id="calendarUrl">
        </label>
        <div class="form-actions">
          <button type="button" id="copyCalendar">复制地址</button>
        </div>` : '<p class="reminder-empty">当前可能已有 Token，但明文地址只在创建/重置时显示一次。如遗失，请重置。</p>'}
        <div class="form-actions">
          <button type="button" class="primary" id="resetCalendar">${feedUrl ? '重置 Token' : '创建 / 重置 Token'}</button>
          <button type="button" class="text-danger" id="revokeCalendar">吊销全部 Token</button>
        </div>
      </section>`;

    body.querySelector('#resetCalendar').addEventListener('click', async (event) => {
      event.target.disabled = true;
      try {
        const data = await request('/api/calendar/tokens', { method: 'POST', body: JSON.stringify({ action: 'reset' }) });
        renderCalendar(data.feedUrl);
        setMessage('新订阅地址已生成；旧 Token 已失效。', 'success');
      } catch (error) {
        event.target.disabled = false;
        setMessage(error.message, 'error');
      }
    });

    body.querySelector('#revokeCalendar').addEventListener('click', async () => {
      await request('/api/calendar/tokens', { method: 'POST', body: JSON.stringify({ action: 'revoke' }) });
      renderCalendar();
      setMessage('所有有效 Token 已吊销。', 'success');
    });

    body.querySelector('#copyCalendar')?.addEventListener('click', async () => {
      const input = body.querySelector('#calendarUrl');
      input.select();
      try { await navigator.clipboard.writeText(input.value); } catch { document.execCommand('copy'); }
      setMessage('订阅地址已复制。', 'success');
    });
  }

  function openReminders(tab = 'notifications') {
    if (!dialog) buildDialog();
    state.tab = tab;
    dialog.querySelectorAll('.daily-tab').forEach((el) => el.classList.toggle('active', el.dataset.tab === tab));
    if (!dialog.open) dialog.showModal();
    loadTab();
    refreshBadge();
  }

  function init() {
    const button = document.querySelector('#reminderButton');
    if (button) button.addEventListener('click', () => openReminders());
    window.FlowdayReminders = { open: openReminders, refreshBadge };
    document.addEventListener('flowday:authenticated', refreshBadge);
    refreshBadge();
    badgeTimer = setInterval(refreshBadge, 60_000);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
