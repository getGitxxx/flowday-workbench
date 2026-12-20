(() => {
  'use strict';

  const SOURCE_LABELS = {
    github: 'GitHub',
    vercel: 'Vercel',
    sentry: 'Sentry',
    generic: 'Webhook',
    system: '系统'
  };

  const STATUS_LABELS = {
    unread: '未读',
    actioned: '已处理',
    ignored: '已忽略'
  };

  const state = {
    events: [],
    counts: { unread: 0, actioned: 0, ignored: 0, all: 0 },
    status: 'unread',
    source: 'all',
    loading: false,
    selected: new Set(),
    batchMode: false,
    expanded: new Set()
  };

  let dialog;
  let listEl;
  let tabsEl;
  let sourceSelect;
  let batchBar;
  let messageEl;
  let refreshButton;
  let syncButton;
  let lastFocused = null;

  async function request(path, options = {}) {
    const response = await fetch(path, {
      credentials: 'same-origin',
      headers: options.body ? { 'content-type': 'application/json' } : undefined,
      ...options
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data?.error?.message || `请求失败（${response.status}）`);
    }
    return data;
  }

  function formatTime(value) {
    if (!value) return '';
    const date = new Date(value);
    const diff = Date.now() - date.getTime();
    if (diff < 60_000) return '刚刚';
    if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
    if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
    return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  }

  function escapeHtml(value) {
    return String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  function taskOptions(selectedTaskId) {
    const tasks = window.FlowdayBoardActions?.getTasks?.() || [];
    const active = tasks.filter((task) => !task.archived);
    return [
      '<option value="">选择任务…</option>',
      ...active.slice(0, 300).map((task) =>
        `<option value="${escapeHtml(task.id)}"${task.id === selectedTaskId ? ' selected' : ''}>${escapeHtml(task.title)}</option>`
      )
    ].join('');
  }

  function setMessage(text, tone = 'muted') {
    if (!messageEl) return;
    messageEl.textContent = text || '';
    messageEl.dataset.tone = tone;
  }

  async function refreshBadge() {
    try {
      const data = await request('/api/inbox?status=unread&limit=1');
      const count = data.counts?.unread || 0;
      const badge = document.querySelector('#inboxCount');
      const button = document.querySelector('#inboxButton');
      if (badge) {
        badge.textContent = count > 99 ? '99+' : String(count);
        badge.hidden = count === 0;
      }
      button?.classList.toggle('has-unread', count > 0);
    } catch {
      // 未登录或网络暂不可用时不打扰主界面。
    }
  }

  async function loadEvents() {
    if (!listEl) return;
    state.loading = true;
    listEl.setAttribute('aria-busy', 'true');
    setMessage('正在加载事件…');

    try {
      const params = new URLSearchParams({ status: state.status, source: state.source, limit: '100' });
      const data = await request(`/api/inbox?${params}`);
      state.events = data.events || [];
      state.counts = data.counts || state.counts;
      state.selected.clear();
      renderTabs();
      renderList();
      renderBatchBar();
      setMessage(state.events.length ? `共 ${state.events.length} 条聚合事件` : '当前筛选下没有事件');
      refreshBadge();
    } catch (error) {
      setMessage(error.message, 'error');
      listEl.innerHTML = `<li class="inbox-empty">${escapeHtml(error.message)}</li>`;
    } finally {
      state.loading = false;
      listEl.removeAttribute('aria-busy');
    }
  }

  function renderTabs() {
    if (!tabsEl) return;
    const tabs = [
      ['unread', '未读'],
      ['actioned', '已处理'],
      ['ignored', '已忽略'],
      ['all', '全部']
    ];

    tabsEl.innerHTML = tabs.map(([key, label]) => {
      const count = state.counts[key] ?? 0;
      return `<button type="button" class="inbox-tab${state.status === key ? ' active' : ''}" data-status="${key}" aria-pressed="${state.status === key}">
        <span>${label}</span><span class="inbox-tab-count">${count}</span>
      </button>`;
    }).join('');
  }

  function actionButtons(event) {
    const parts = [];
    if (event.status === 'unread') {
      parts.push('<button type="button" class="inbox-action primary" data-action="convert">转为任务</button>');
      parts.push('<button type="button" class="inbox-action" data-action="toggle-append">追加</button>');
      parts.push('<button type="button" class="inbox-action" data-action="ignore">忽略</button>');
      parts.push('<button type="button" class="inbox-action ghost" data-action="action">已处理</button>');
    } else if (event.status === 'ignored') {
      parts.push('<button type="button" class="inbox-action primary" data-action="restore">恢复为未读</button>');
      parts.push('<button type="button" class="inbox-action" data-action="convert">转为任务</button>');
    } else {
      parts.push('<button type="button" class="inbox-action" data-action="restore">重新打开</button>');
      parts.push('<button type="button" class="inbox-action" data-action="convert">再建任务</button>');
    }
    parts.push('<button type="button" class="inbox-action ghost" data-action="expand">详情</button>');
    return parts.join('');
  }

  function renderList() {
    if (!listEl) return;

    if (!state.events.length) {
      listEl.innerHTML = `
        <li class="inbox-empty-state">
          <strong>这里很安静</strong>
          <span>GitHub、Vercel 和通用 Webhook 的聚合事件会出现在这里。</span>
        </li>`;
      return;
    }

    listEl.innerHTML = state.events.map((event) => {
      const expanded = state.expanded.has(event.id);
      const checked = state.selected.has(event.id) ? 'checked' : '';
      const payload = escapeHtml(JSON.stringify(event.payload || {}, null, 2));
      const sourceLabel = SOURCE_LABELS[event.source] || event.source;
      const taskOptionsHtml = taskOptions(event.taskId);
      const linkedTask = event.taskId
        ? (window.FlowdayBoardActions?.getTasks?.() || []).find((task) => task.id === event.taskId)
        : null;

      return `
        <li class="inbox-item severity-${escapeHtml(event.severity)} status-${escapeHtml(event.status)}${expanded ? ' expanded' : ''}" data-event-id="${event.id}">
          <div class="inbox-item-main">
            <input class="inbox-select" type="checkbox" aria-label="选择事件" data-select="${event.id}" ${checked} ${state.batchMode ? '' : 'hidden'}>
            <span class="inbox-severity" title="${escapeHtml(event.severity)}" aria-hidden="true"></span>
            <div class="inbox-content">
              <div class="inbox-item-top">
                <span class="inbox-source source-${escapeHtml(event.source)}">${sourceLabel}</span>
                <span class="inbox-event-type">${escapeHtml(event.eventType)}</span>
                ${event.occurrenceCount > 1 ? `<span class="inbox-count" title="聚合出现次数">×${event.occurrenceCount}</span>` : ''}
                <time datetime="${escapeHtml(event.lastSeenAt)}">${formatTime(event.lastSeenAt)}</time>
              </div>
              <h3>${escapeHtml(event.title)}</h3>
              ${event.summary ? `<p>${escapeHtml(event.summary)}</p>` : ''}
              <div class="inbox-meta">
                ${event.repo ? `<span>${escapeHtml(event.repo)}</span>` : ''}
                ${event.url ? `<a href="${escapeHtml(event.url)}" target="_blank" rel="noopener noreferrer">查看来源 ↗</a>` : ''}
                ${linkedTask ? `<button type="button" class="inbox-linked-task" data-action="open-task" data-task-id="${escapeHtml(event.taskId)}">任务：${escapeHtml(linkedTask.title)}</button>` : event.taskId ? '<span>已关联任务</span>' : ''}
              </div>
              <div class="inbox-actions">${actionButtons(event)}</div>
              <div class="inbox-append-row" ${expanded && state.appendFor === event.id ? '' : 'hidden'}>
                <select aria-label="选择要追加的任务" data-task-select>${taskOptionsHtml}</select>
                <button type="button" class="inbox-action primary" data-action="append-confirm">追加到 Markdown</button>
              </div>
              <div class="inbox-details" ${expanded ? '' : 'hidden'}>
                <div class="inbox-detail-grid">
                  <span>状态<b>${STATUS_LABELS[event.status] || event.status}</b></span>
                  <span>首次出现<b>${new Date(event.firstSeenAt).toLocaleString('zh-CN')}</b></span>
                  <span>最近出现<b>${new Date(event.lastSeenAt).toLocaleString('zh-CN')}</b></span>
                </div>
                <pre>${payload}</pre>
              </div>
              <div class="inbox-convert-result" data-result hidden></div>
            </div>
          </div>
        </li>`;
    }).join('');
  }

  function renderBatchBar() {
    if (!batchBar) return;
    const count = state.selected.size;
    batchBar.hidden = !state.batchMode;
    batchBar.innerHTML = `
      <span>已选 ${count} 条</span>
      <button type="button" data-batch="ignore" ${count ? '' : 'disabled'}>批量忽略</button>
      <button type="button" data-batch="action" ${count ? '' : 'disabled'}>批量标记处理</button>
      <button type="button" data-batch="restore" ${count ? '' : 'disabled'}>恢复未读</button>
      <button type="button" data-batch="cancel">退出批量</button>
    `;
  }

  async function updateStatus(eventId, status, taskId) {
    await request('/api/inbox/item?id=' + encodeURIComponent(eventId), {
      method: 'PATCH',
      body: JSON.stringify({ status, ...(taskId ? { taskId } : {}) })
    });
    await loadEvents();
  }

  async function convertEvent(event, mode, taskId) {
    const item = listEl.querySelector(`[data-event-id="${event.id}"]`);
    const resultEl = item?.querySelector('[data-result]');
    if (resultEl) {
      resultEl.hidden = false;
      resultEl.textContent = mode === 'append' ? '正在追加…' : '正在创建任务…';
      resultEl.dataset.tone = 'muted';
    }

    try {
      const data = await request('/api/inbox/convert', {
        method: 'POST',
        body: JSON.stringify({ eventId: event.id, mode, taskId })
      });

      await window.FlowdayBoard?.syncNow?.();
      state.status = 'actioned';
      await loadEvents();
      setMessage(
        mode === 'append' ? '已追加到任务的 Markdown 笔记。' : '已创建并关联任务，可在“已处理”中打开。',
        'success'
      );
      await refreshBadge();

      const processedItem = listEl.querySelector(`[data-event-id="${event.id}"]`);
      const processedResult = processedItem?.querySelector('[data-result]');
      if (processedResult) {
        processedResult.hidden = false;
        processedResult.dataset.tone = 'success';
        processedResult.textContent = mode === 'append' ? '已追加到任务。' : '已创建任务。';
        const open = document.createElement('button');
        open.type = 'button';
        open.className = 'inbox-action';
        open.textContent = '打开任务';
        open.addEventListener('click', () => openTask(data.taskId));
        processedResult.append(' ', open);
      }
    } catch (error) {
      if (resultEl) {
        resultEl.textContent = error.message;
        resultEl.dataset.tone = 'error';
      }
    }
  }

  async function openTask(taskId) {
    if (!taskId) return;
    try {
      await window.FlowdayBoard?.syncNow?.();
    } catch {
      // 本地 actions 仍可能已有任务。
    }

    let tasks = window.FlowdayBoardActions?.getTasks?.() || [];
    for (let i = 0; i < 10 && !tasks.some((task) => task.id === taskId); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      tasks = window.FlowdayBoardActions?.getTasks?.() || [];
    }

    closeInbox();
    window.FlowdayBoardActions?.openEdit?.(taskId);
  }

  async function handleListClick(event) {
    const button = event.target.closest('button[data-action]');
    const select = event.target.closest('[data-task-select]');
    const item = event.target.closest('[data-event-id]');
    if (!item) return;
    const eventId = item.dataset.eventId;
    const current = state.events.find((entry) => entry.id === eventId);
    if (!current) return;

    if (event.target.matches('[data-select]')) {
      if (event.target.checked) state.selected.add(eventId);
      else state.selected.delete(eventId);
      renderBatchBar();
      return;
    }

    if (!button) return;
    const action = button.dataset.action;

    if (action === 'expand') {
      if (state.expanded.has(eventId)) state.expanded.delete(eventId);
      else state.expanded.add(eventId);
      state.appendFor = null;
      renderList();
      return;
    }

    if (action === 'toggle-append') {
      state.appendFor = state.appendFor === eventId ? null : eventId;
      if (!state.expanded.has(eventId)) state.expanded.add(eventId);
      renderList();
      const row = listEl.querySelector(`[data-event-id="${eventId}"] .inbox-append-row`);
      row?.querySelector('select')?.focus();
      return;
    }

    if (action === 'append-confirm') {
      const taskSelect = item.querySelector('[data-task-select]');
      const taskId = taskSelect?.value;
      if (!taskId) {
        taskSelect?.focus();
        setMessage('请先选择要追加的任务。', 'error');
        return;
      }
      await convertEvent(current, 'append', taskId);
      return;
    }

    if (action === 'convert') {
      await convertEvent(current, 'create');
      return;
    }

    if (action === 'ignore') {
      await updateStatus(eventId, 'ignored');
      return;
    }

    if (action === 'action') {
      await updateStatus(eventId, 'actioned');
      return;
    }

    if (action === 'restore') {
      await updateStatus(eventId, 'unread');
      return;
    }

    if (action === 'open-task') {
      await openTask(button.dataset.taskId || current.taskId);
    }
  }

  async function handleBatchClick(event) {
    const button = event.target.closest('[data-batch]');
    if (!button) return;
    const action = button.dataset.batch;

    if (action === 'cancel') {
      state.batchMode = false;
      state.selected.clear();
      renderList();
      renderBatchBar();
      return;
    }

    const statusMap = { ignore: 'ignored', action: 'actioned', restore: 'unread' };
    const status = statusMap[action];
    if (!status || state.selected.size === 0) return;

    button.disabled = true;
    try {
      await request('/api/inbox/batch', {
        method: 'POST',
        body: JSON.stringify({ ids: [...state.selected], action })
      });
      state.selected.clear();
      state.batchMode = false;
      await loadEvents();
    } catch (error) {
      setMessage(error.message, 'error');
      button.disabled = false;
    }
  }

  async function runDeliverySync() {
    if (!syncButton) return;
    syncButton.disabled = true;
    const original = syncButton.textContent;
    syncButton.textContent = '同步中…';
    setMessage('正在补偿同步 GitHub Checks 与 Vercel Deployments…');
    try {
      const result = await request('/api/delivery', { method: 'POST' });
      const errors = result.errors?.length ? `，${result.errors.length} 个来源异常` : '';
      setMessage(`同步完成：部署 ${result.deployments?.deployments ?? 0} 条，检查 ${result.checks?.checks ?? 0} 项${errors}`, result.ok ? 'success' : 'error');
      await loadEvents();
    } catch (error) {
      setMessage(error.message, 'error');
    } finally {
      syncButton.disabled = false;
      syncButton.textContent = original;
    }
  }

  function buildDialog() {
    dialog = document.createElement('dialog');
    dialog.className = 'inbox-dialog';
    dialog.id = 'inboxDialog';
    dialog.setAttribute('aria-labelledby', 'inboxTitle');
    dialog.innerHTML = `
      <div class="inbox-shell">
        <header class="inbox-header">
          <div>
            <span class="inbox-kicker">INBOX</span>
            <h2 id="inboxTitle">事件收件箱</h2>
          </div>
          <div class="inbox-header-actions">
            <button type="button" class="inbox-tool" id="inboxSyncDelivery">同步 CI/部署</button>
            <button type="button" class="inbox-tool" id="inboxBatchToggle">批量</button>
            <button type="button" class="inbox-tool" id="inboxRefresh">刷新</button>
            <button type="button" class="inbox-close" id="inboxClose" aria-label="关闭收件箱">×</button>
          </div>
        </header>
        <div class="inbox-filters">
          <div class="inbox-tabs" role="tablist" id="inboxTabs"></div>
          <select id="inboxSource" aria-label="按来源筛选">
            <option value="all">全部来源</option>
            <option value="github">GitHub</option>
            <option value="vercel">Vercel</option>
            <option value="generic">通用 Webhook</option>
            <option value="system">系统</option>
          </select>
        </div>
        <div class="inbox-batch-bar" id="inboxBatchBar" hidden></div>
        <p class="inbox-message" id="inboxMessage" aria-live="polite"></p>
        <ul class="inbox-list" id="inboxList"></ul>
        <footer class="inbox-footer">相同来源、对象、错误指纹或部署 ID 的事件会自动聚合。</footer>
      </div>
    `;
    document.body.append(dialog);

    listEl = dialog.querySelector('#inboxList');
    tabsEl = dialog.querySelector('#inboxTabs');
    sourceSelect = dialog.querySelector('#inboxSource');
    batchBar = dialog.querySelector('#inboxBatchBar');
    messageEl = dialog.querySelector('#inboxMessage');
    refreshButton = dialog.querySelector('#inboxRefresh');
    syncButton = dialog.querySelector('#inboxSyncDelivery');

    tabsEl.addEventListener('click', (event) => {
      const tab = event.target.closest('[data-status]');
      if (!tab) return;
      state.status = tab.dataset.status;
      state.selected.clear();
      loadEvents();
    });

    sourceSelect.addEventListener('change', () => {
      state.source = sourceSelect.value;
      loadEvents();
    });

    refreshButton.addEventListener('click', loadEvents);
    syncButton.addEventListener('click', runDeliverySync);
    dialog.querySelector('#inboxBatchToggle').addEventListener('click', () => {
      state.batchMode = !state.batchMode;
      state.selected.clear();
      renderList();
      renderBatchBar();
    });
    dialog.querySelector('#inboxClose').addEventListener('click', closeInbox);
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) closeInbox();
      handleListClick(event);
    });
    batchBar.addEventListener('click', handleBatchClick);
    dialog.addEventListener('close', () => {
      if (lastFocused?.isConnected) lastFocused.focus();
    });
  }

  function openInbox() {
    if (!dialog) buildDialog();
    lastFocused = document.activeElement;
    if (!dialog.open) dialog.showModal();
    state.expanded.clear();
    state.appendFor = null;
    loadEvents();
  }

  function closeInbox() {
    if (dialog?.open) dialog.close();
  }

  function init() {
    const button = document.querySelector('#inboxButton');
    if (!button) return;
    button.addEventListener('click', openInbox);
    window.FlowdayInbox = { open: openInbox, refreshBadge };
    document.addEventListener('flowday:authenticated', refreshBadge);
    window.addEventListener('flowday:board-rendered', () => {
      if (dialog?.open) renderList();
    });
    refreshBadge();
    setInterval(refreshBadge, 60_000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
