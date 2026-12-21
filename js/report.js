(() => {
  'use strict';

  const state = {
    date: localDate(),
    tab: 'plan',
    period: 'day',
    periodMeta: null,
    plan: null,
    timeData: { entries: [], totalMinutes: 0, active: null },
    report: null,
    loading: false,
    timerInterval: null
  };

  let dialog;
  let root;
  let lastFocused = null;

  function localDate(date = new Date()) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  function shiftDate(dateString, delta) {
    const date = new Date(`${dateString}T12:00:00`);
    date.setDate(date.getDate() + delta);
    return localDate(date);
  }

  function shiftMonth(dateString, delta) {
    const [year, month, day] = dateString.split('-').map(Number);
    const date = new Date(year, month - 1 + delta, Math.min(day, 28), 12);
    return localDate(date);
  }

  function shiftAnchor(dateString, direction) {
    if (state.tab === 'report' && state.period === 'week') {
      return shiftDate(dateString, direction * 7);
    }
    if (state.tab === 'report' && state.period === 'month') {
      return shiftMonth(dateString, direction);
    }
    return shiftDate(dateString, direction);
  }

  function periodLabel() {
    if (state.period === 'week') return '周报';
    if (state.period === 'month') return '月报';
    return '日报';
  }

  function formatMinutes(minutes) {
    const total = Math.max(0, Math.round(Number(minutes) || 0));
    const h = Math.floor(total / 60);
    const m = total % 60;
    return h ? `${h}h ${m}m` : `${m}m`;
  }

  function escapeHtml(value) {
    return String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  function tasks() {
    return (window.FlowdayBoardActions?.getTasks?.() || [])
      .filter((task) => !task.archived)
      .sort((a, b) => (a.sortIndex || 0) - (b.sortIndex || 0));
  }

  async function request(path, options = {}) {
    const response = await fetch(path, {
      credentials: 'same-origin',
      ...options,
      headers: options.body ? { 'content-type': 'application/json' } : options.headers
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data?.error?.message || `请求失败（${response.status}）`);
    return data;
  }

  function setMessage(text, tone = 'muted') {
    const el = root?.querySelector('#dailyMessage');
    if (!el) return;
    el.textContent = text || '';
    el.dataset.tone = tone;
  }

  function buildDialog() {
    dialog = document.createElement('dialog');
    dialog.className = 'daily-dialog';
    dialog.id = 'dailyDialog';
    dialog.innerHTML = `
      <div class="daily-shell">
        <header class="daily-header">
          <div>
            <span class="daily-kicker">PLAN · TIME · REPORT</span>
            <h2>每日计划与日报</h2>
          </div>
          <button type="button" class="daily-close" id="dailyClose" aria-label="关闭">×</button>
        </header>

        <div class="daily-datebar">
          <button type="button" class="daily-date-nav" id="dayPrev" aria-label="前一天">‹</button>
          <input type="date" id="dailyDate" aria-label="选择日期">
          <button type="button" class="daily-date-nav" id="dayNext" aria-label="后一天">›</button>
          <div class="daily-tabs" role="tablist">
            <button type="button" class="daily-tab active" data-tab="plan">今日重点</button>
            <button type="button" class="daily-tab" data-tab="time">工时记录</button>
            <button type="button" class="daily-tab" data-tab="report">日报</button>
          </div>
        </div>

        <p class="daily-message" id="dailyMessage" aria-live="polite"></p>
        <div class="daily-body" id="dailyBody"></div>

        <footer class="daily-footer">
          <span>日报按 Asia/Shanghai 自然日聚合；定时任务每天 23:30（北京时间）运行，托管平台调度可能延迟。</span>
        </footer>
      </div>
    `;
    document.body.append(dialog);
    root = dialog.querySelector('.daily-shell');

    dialog.querySelector('#dailyClose').addEventListener('click', closeDialog);
    dialog.addEventListener('click', (event) => { if (event.target === dialog) closeDialog(); });
    dialog.querySelector('#dayPrev').addEventListener('click', () => changeDate(shiftAnchor(state.date, -1)));
    dialog.querySelector('#dayNext').addEventListener('click', () => changeDate(shiftAnchor(state.date, 1)));
    dialog.querySelector('#dailyDate').addEventListener('change', (event) => {
      if (event.target.value) changeDate(event.target.value);
    });
    dialog.querySelector('.daily-tabs').addEventListener('click', (event) => {
      const tab = event.target.closest('[data-tab]');
      if (!tab) return;
      state.tab = tab.dataset.tab;
      render();
      loadActiveTab();
    });
    dialog.addEventListener('close', stopTicker);
  }

  async function changeDate(date) {
    state.date = date;
    dialog.querySelector('#dailyDate').value = date;
    await loadActiveTab();
  }

  async function loadActiveTab() {
    if (state.tab === 'plan') await loadPlan();
    if (state.tab === 'time') await loadTime();
    if (state.tab === 'report') await loadReport();
  }

  function render() {
    dialog.querySelectorAll('.daily-tab').forEach((tab) => {
      const active = tab.dataset.tab === state.tab;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    dialog.querySelector('#dailyDate').value = state.date;
    if (state.tab === 'plan') renderPlan();
    if (state.tab === 'time') renderTime();
    if (state.tab === 'report') renderReport();
  }

  async function loadPlan() {
    setMessage('加载计划…');
    try {
      const data = await request(`/api/daily-plan?date=${state.date}`);
      state.plan = data.plan;
      renderPlan();
      setMessage('');
    } catch (error) {
      setMessage(error.message, 'error');
    }
  }

  function renderPlan() {
    const plan = state.plan || { focusTaskIds: [], blocked: '', tomorrow: '', notes: '' };
    const selected = new Set(plan.focusTaskIds || []);
    const taskList = tasks();
    const body = dialog.querySelector('#dailyBody');

    body.innerHTML = `
      <section class="plan-grid">
        <div class="plan-focus">
          <div class="section-head">
            <h3>今日重点任务</h3>
            <span>${selected.size}/5</span>
          </div>
          <div class="focus-list">
            ${taskList.map((task) => `
              <label class="focus-option${selected.has(task.id) ? ' checked' : ''}">
                <input type="checkbox" value="${escapeHtml(task.id)}" ${selected.has(task.id) ? 'checked' : ''}>
                <span class="focus-status status-${escapeHtml(task.status)}">${task.status === 'done' ? '✓' : task.status === 'doing' ? '◐' : '○'}</span>
                <span class="focus-title">${escapeHtml(task.title)}</span>
                ${task.dueDate ? `<time>${escapeHtml(task.dueDate.slice(5))}</time>` : ''}
              </label>
            `).join('') || '<p class="daily-empty">暂无任务。</p>'}
          </div>
        </div>
        <div class="plan-fields">
          <label>阻塞与风险
            <textarea id="planBlocked" rows="4" placeholder="例如：等待生产日志权限；某个接口偶发 500。">${escapeHtml(plan.blocked)}</textarea>
          </label>
          <label>明日计划
            <textarea id="planTomorrow" rows="4" placeholder="每行一项，日报会转为清单。">${escapeHtml(plan.tomorrow)}</textarea>
          </label>
          <label>备注
            <textarea id="planNotes" rows="3" placeholder="会议结论、上下文链接等。">${escapeHtml(plan.notes)}</textarea>
          </label>
          <div class="form-actions">
            <button type="button" class="primary" id="savePlan">保存计划</button>
            <span class="save-hint">保存后会作为日报事实来源</span>
          </div>
        </div>
      </section>
    `;

    body.querySelectorAll('.focus-option input').forEach((input) => {
      input.addEventListener('change', () => {
        const checkedCount = body.querySelectorAll('.focus-option input:checked').length;
        if (checkedCount > 5) {
          input.checked = false;
          setMessage('每日重点最多选择 5 项。', 'error');
          return;
        }
        input.closest('.focus-option').classList.toggle('checked', input.checked);
        body.querySelector('.section-head span').textContent = `${checkedCount}/5`;
      });
    });

    body.querySelector('#savePlan').addEventListener('click', savePlan);
  }

  async function savePlan() {
    const body = dialog.querySelector('#dailyBody');
    const focusTaskIds = [...body.querySelectorAll('.focus-option input:checked')].map((input) => input.value);
    const payload = {
      date: state.date,
      focusTaskIds,
      blocked: body.querySelector('#planBlocked').value,
      tomorrow: body.querySelector('#planTomorrow').value,
      notes: body.querySelector('#planNotes').value
    };

    try {
      const data = await request('/api/daily-plan', { method: 'PUT', body: JSON.stringify(payload) });
      state.plan = data.plan;
      setMessage('计划已保存。', 'success');
    } catch (error) {
      setMessage(error.message, 'error');
    }
  }

  async function loadTime() {
    setMessage('加载工时…');
    try {
      const data = await request(`/api/time-entries?date=${state.date}`);
      state.timeData = data;
      renderTime();
      setMessage(`合计 ${formatMinutes(data.totalMinutes)}`);
      startTicker();
    } catch (error) {
      setMessage(error.message, 'error');
    }
  }

  function taskOptions(selectedId) {
    return tasks().map((task) =>
      `<option value="${escapeHtml(task.id)}"${task.id === selectedId ? ' selected' : ''}>${escapeHtml(task.title)}</option>`
    ).join('');
  }

  function renderTime() {
    const { entries = [], totalMinutes = 0, active = null } = state.timeData;
    const body = dialog.querySelector('#dailyBody');
    const activeTask = active ? tasks().find((task) => task.id === active.taskId) : null;

    body.innerHTML = `
      <section class="time-layout">
        <div class="time-entry-form">
          <h3>记录工时</h3>
          <div class="timer-box ${active ? 'running' : ''}">
            <div>
              <span class="timer-label">${active ? '计时中' : '计时器'}</span>
              <strong id="timerDisplay">${active ? elapsed(active.startedAt) : '00:00'}</strong>
              <p>${active ? escapeHtml(activeTask?.title || active.taskTitle || '任务') : '选择任务后开始，停止时自动结算。'}</p>
            </div>
            ${active
              ? `<button type="button" class="danger" id="stopTimer">停止并保存</button>`
              : `<div class="timer-start-row">
                   <select id="timerTask">${taskOptions()}</select>
                   <button type="button" class="primary" id="startTimer">开始</button>
                 </div>`}
          </div>

          <div class="manual-row">
            <select id="manualTask" aria-label="任务">${taskOptions()}</select>
            <label class="minutes-input">分钟
              <input type="number" id="manualMinutes" min="1" max="1440" value="30">
            </label>
          </div>
          <input type="text" id="manualNote" maxlength="500" placeholder="备注（可选），例如：联调、Review、排查部署">
          <button type="button" class="primary block" id="addManual">添加工时</button>
        </div>

        <div class="time-list-panel">
          <div class="section-head">
            <h3>${state.date} 记录</h3>
            <span>${formatMinutes(totalMinutes)}</span>
          </div>
          <ul class="time-list">
            ${entries.map((entry) => `
              <li data-entry-id="${entry.id}">
                <div class="time-entry-head">
                  <span class="time-task">${escapeHtml(entry.taskTitle)}</span>
                  <span class="time-source">${entry.source === 'timer' ? '计时' : '手工'}</span>
                </div>
                <div class="time-edit-row">
                  <input type="number" min="1" max="1440" value="${entry.durationMinutes}" data-minutes aria-label="分钟">
                  <input type="text" value="${escapeHtml(entry.note || '')}" data-note placeholder="备注" aria-label="备注">
                  <button type="button" data-save-entry>保存</button>
                  <button type="button" class="text-danger" data-delete-entry>删除</button>
                </div>
              </li>
            `).join('') || '<li class="daily-empty">这一天还没有工时记录。</li>'}
          </ul>
        </div>
      </section>
    `;

    const start = body.querySelector('#startTimer');
    start?.addEventListener('click', async () => {
      const taskId = body.querySelector('#timerTask').value;
      start.disabled = true;
      try {
        await request('/api/time-entries/timer', { method: 'POST', body: JSON.stringify({ action: 'start', taskId }) });
        await loadTime();
        window.FlowdayBoard?.syncNow?.();
      } catch (error) {
        start.disabled = false;
        setMessage(error.message, 'error');
      }
    });

    body.querySelector('#stopTimer')?.addEventListener('click', async (event) => {
      event.target.disabled = true;
      try {
        await request('/api/time-entries/timer', {
          method: 'POST',
          body: JSON.stringify({ action: 'stop', id: active.id })
        });
        await loadTime();
        window.FlowdayBoard?.syncNow?.();
      } catch (error) {
        event.target.disabled = false;
        setMessage(error.message, 'error');
      }
    });

    body.querySelector('#addManual').addEventListener('click', async (event) => {
      const taskId = body.querySelector('#manualTask').value;
      const durationMinutes = Number(body.querySelector('#manualMinutes').value);
      const note = body.querySelector('#manualNote').value;
      event.target.disabled = true;
      try {
        await request('/api/time-entries', {
          method: 'POST',
          body: JSON.stringify({ date: state.date, taskId, durationMinutes, note })
        });
        await loadTime();
        window.FlowdayBoard?.syncNow?.();
      } catch (error) {
        event.target.disabled = false;
        setMessage(error.message, 'error');
      }
    });

    body.querySelectorAll('[data-entry-id]').forEach((item) => {
      const id = item.dataset.entryId;
      item.querySelector('[data-save-entry]').addEventListener('click', async (button) => {
        const durationMinutes = Number(item.querySelector('[data-minutes]').value);
        const note = item.querySelector('[data-note]').value;
        button.target.disabled = true;
        try {
          await request(`/api/time-entries/item?id=${id}`, {
            method: 'PATCH',
            body: JSON.stringify({ durationMinutes, note })
          });
          await loadTime();
          window.FlowdayBoard?.syncNow?.();
        } catch (error) {
          setMessage(error.message, 'error');
          button.target.disabled = false;
        }
      });

      item.querySelector('[data-delete-entry]').addEventListener('click', async () => {
        if (!window.confirm('删除这条工时记录？')) return;
        try {
          await request(`/api/time-entries/item?id=${id}`, { method: 'DELETE' });
          await loadTime();
          window.FlowdayBoard?.syncNow?.();
        } catch (error) {
          setMessage(error.message, 'error');
        }
      });
    });
  }

  function elapsed(startedAt) {
    const ms = Math.max(0, Date.now() - new Date(startedAt).getTime());
    const total = Math.floor(ms / 1000);
    const h = String(Math.floor(total / 3600)).padStart(2, '0');
    const m = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
    const s = String(total % 60).padStart(2, '0');
    return `${h}:${m}:${s}`;
  }

  function startTicker() {
    stopTicker();
    state.timerInterval = setInterval(() => {
      const active = state.timeData.active;
      const display = dialog?.querySelector('#timerDisplay');
      if (active && display) display.textContent = elapsed(active.startedAt);
    }, 1000);
  }

  function stopTicker() {
    if (state.timerInterval) clearInterval(state.timerInterval);
    state.timerInterval = null;
  }

  async function loadReport() {
    const label = periodLabel();
    setMessage(`加载${label}…`);
    try {
      if (state.period === 'day') {
        const data = await request(`/api/reports/daily?date=${state.date}`);
        state.report = data.report;
        state.periodMeta = { periodStart: state.date, periodEnd: state.date };
      } else {
        const params = new URLSearchParams({ period: state.period, date: state.date });
        const data = await request(`/api/reports/period?${params}`);
        state.report = data.report;
        state.periodMeta = {
          periodStart: data.periodStart,
          periodEnd: data.periodEnd
        };
        if (data.periodStart) {
          state.date = data.periodStart;
          const dateInput = dialog?.querySelector('#dailyDate');
          if (dateInput) dateInput.value = data.periodStart;
        }
      }
      renderReport();
      setMessage(state.report
        ? (state.report.edited ? '已加载手动编辑版本。' : '已加载自动生成版本。')
        : `尚未生成，点击“生成${label}”汇总周期事实。`);
    } catch (error) {
      setMessage(error.message, 'error');
    }
  }

  function renderReport() {
    const report = state.report;
    const content = report?.contentMd || '';
    const body = dialog.querySelector('#dailyBody');

    const label = periodLabel();
    const range = state.period === 'day'
      ? state.date
      : `${state.periodMeta?.periodStart || state.date} ~ ${state.periodMeta?.periodEnd || '…'}`;

    body.innerHTML = `
      <section class="report-layout">
        <div class="report-period-bar">
          <div class="period-switch" role="group" aria-label="报告周期">
            <button type="button" data-period="day" class="${state.period === 'day' ? 'active' : ''}">日报</button>
            <button type="button" data-period="week" class="${state.period === 'week' ? 'active' : ''}">周报</button>
            <button type="button" data-period="month" class="${state.period === 'month' ? 'active' : ''}">月报</button>
          </div>
          <span class="report-range">${escapeHtml(range)}</span>
        </div>
        <div class="report-toolbar">
          <button type="button" class="primary" id="generateReport">${report ? '重新生成' : `生成${label}`}</button>
          <button type="button" id="saveReport">保存编辑</button>
          <button type="button" id="previewReport">预览</button>
          <button type="button" id="copyReport">复制 Markdown</button>
          <button type="button" id="downloadReport">下载 .md</button>
          <span class="report-status">${report?.edited ? '已手动编辑' : report ? '自动生成' : '无内容'}</span>
        </div>
        <div class="report-editor-wrap">
          <textarea id="reportEditor" spellcheck="true" placeholder="点击“生成日报”，或直接在此撰写。">${escapeHtml(content)}</textarea>
          <article class="report-preview markdown-preview" id="reportPreview" hidden></article>
        </div>
        ${report?.generatedData ? `<div class="report-facts">事实计数：任务 ${report.generatedData.taskIds?.length ?? report.generatedData.completedTasks ?? 0} · PR ${report.generatedData.pullRequests ?? 0} · CI ${report.generatedData.checks ?? 0} · 部署 ${report.generatedData.deployments ?? 0} · 工时 ${formatMinutes(report.generatedData.totalMinutes)}</div>` : '<div class="report-facts">生成内容会映射任务、PR、CI、部署、工时与阻塞，并保留可点击来源。</div>'}
      </section>
    `;

    const editor = body.querySelector('#reportEditor');
    const preview = body.querySelector('#reportPreview');
    let previewing = false;

    body.querySelector('.period-switch').addEventListener('click', async (event) => {
      const button = event.target.closest('[data-period]');
      if (!button || button.dataset.period === state.period) return;
      state.period = button.dataset.period;
      state.report = null;
      state.periodMeta = null;
      renderReport();
      await loadReport();
    });

    body.querySelector('#generateReport').addEventListener('click', generateReport);
    body.querySelector('#saveReport').addEventListener('click', saveReport);
    body.querySelector('#previewReport').addEventListener('click', (event) => {
      previewing = !previewing;
      editor.hidden = previewing;
      preview.hidden = !previewing;
      event.target.textContent = previewing ? '继续编辑' : '预览';
      if (previewing) {
        preview.innerHTML = window.FlowdayTaskDetail?.renderMarkdown?.(editor.value) || `<pre>${escapeHtml(editor.value)}</pre>`;
      }
    });
    body.querySelector('#copyReport').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(editor.value);
        setMessage('Markdown 已复制。', 'success');
      } catch {
        editor.select();
        document.execCommand('copy');
        setMessage('Markdown 已复制。', 'success');
      }
    });
    body.querySelector('#downloadReport').addEventListener('click', () => {
      const blob = new Blob([editor.value], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const fileScope = state.period === 'day'
        ? state.date
        : `${state.periodMeta?.periodStart || state.date}_${state.periodMeta?.periodEnd || ''}`;
      a.download = `flowday-${state.period}-report-${fileScope}.md`;
      a.click();
      URL.revokeObjectURL(url);
    });
  }

  async function generateReport() {
    const hasManualEdits = state.report?.edited;
    if (hasManualEdits && !window.confirm('重新生成会覆盖当前手动编辑内容，确定继续？')) return;

    const button = dialog.querySelector('#generateReport');
    button.disabled = true;
    setMessage('正在聚合任务、交付和工时…');
    try {
      let data;
      if (state.period === 'day') {
        data = await request('/api/reports/daily', {
          method: 'POST',
          body: JSON.stringify({ date: state.date, force: Boolean(hasManualEdits) })
        });
      } else {
        data = await request('/api/reports/period', {
          method: 'POST',
          body: JSON.stringify({
            period: state.period,
            date: state.date,
            force: Boolean(hasManualEdits)
          })
        });
        state.periodMeta = {
          periodStart: data.periodStart,
          periodEnd: data.periodEnd
        };
        state.date = data.periodStart || state.date;
      }
      state.report = data.report;
      renderReport();
      setMessage(data.preserved ? '检测到手动编辑版本，已保留；可编辑后保存。' : `${periodLabel()}已生成。`, 'success');
    } catch (error) {
      setMessage(error.message, 'error');
      button.disabled = false;
    }
  }

  async function saveReport() {
    const contentMd = dialog.querySelector('#reportEditor').value;
    if (!contentMd.trim()) return setMessage('报告内容不能为空。', 'error');
    try {
      let data;
      if (state.period === 'day') {
        data = await request('/api/reports/daily', {
          method: 'POST',
          body: JSON.stringify({ action: 'save', date: state.date, contentMd })
        });
      } else {
        data = await request('/api/reports/period', {
          method: 'POST',
          body: JSON.stringify({
            action: 'save',
            period: state.period,
            date: state.date,
            contentMd
          })
        });
        state.periodMeta = {
          periodStart: data.report?.periodStart || state.periodMeta?.periodStart,
          periodEnd: data.report?.periodEnd || state.periodMeta?.periodEnd
        };
      }
      state.report = data.report;
      setMessage(`${periodLabel()}已保存，刷新后仍保留。`, 'success');
    } catch (error) {
      setMessage(error.message, 'error');
    }
  }

  function openDialog(tab = 'plan', options = {}) {
    if (!dialog) buildDialog();
    lastFocused = document.activeElement;
    state.tab = tab;
    state.date = options.date || localDate();
    state.period = ['day', 'week', 'month'].includes(options.period) ? options.period : 'day';
    state.periodMeta = null;
    state.report = null;
    if (!dialog.open) dialog.showModal();
    render();
    loadActiveTab();
  }

  function closeDialog() {
    if (dialog?.open) dialog.close();
    stopTicker();
    if (lastFocused?.isConnected) lastFocused.focus();
  }

  function handleDeepLink() {
    const params = new URLSearchParams(location.search);
    const taskId = params.get('task');
    const reportDate = params.get('report');
    const reportPeriod = params.get('period');

    if (reportDate && /^\d{4}-\d{2}-\d{2}$/.test(reportDate)) {
      let tries = 0;
      const timer = setInterval(() => {
        tries += 1;
        if (window.FlowdayAuth?.getUser?.()) {
          clearInterval(timer);
          openDialog('report', {
            date: reportDate,
            period: ['week', 'month'].includes(reportPeriod) ? reportPeriod : 'day'
          });
          const url = new URL(location.href);
          url.searchParams.delete('report');
          url.searchParams.delete('period');
          history.replaceState({}, '', url);
        } else if (tries > 24) {
          clearInterval(timer);
        }
      }, 500);
      return;
    }

    if (!taskId) return;
    let tries = 0;
    const timer = setInterval(() => {
      tries += 1;
      const ready = window.FlowdayBoardActions && tasks().some((task) => task.id === taskId);
      if (ready) {
        clearInterval(timer);
        window.FlowdayBoardActions.openEdit(taskId);
        const url = new URL(location.href);
        url.searchParams.delete('task');
        history.replaceState({}, '', url);
      } else if (tries > 24) {
        clearInterval(timer);
      }
    }, 500);
  }

  function init() {
    const button = document.querySelector('#dailyButton');
    if (button) button.addEventListener('click', () => openDialog('plan'));
    window.FlowdayDaily = { open: openDialog };
    window.addEventListener('flowday:board-rendered', () => {
      if (dialog?.open && state.tab === 'plan') renderPlan();
      if (dialog?.open && state.tab === 'time' && !state.timeData.entries.length) renderTime();
    });
    handleDeepLink();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
