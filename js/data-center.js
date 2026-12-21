(() => {
  'use strict';

  let dialog;
  let body;
  let tab = 'backup';

  function escapeHtml(value) {
    return String(value ?? '')
      .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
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
    const el = dialog?.querySelector('#dataCenterMessage');
    if (!el) return;
    el.textContent = text;
    el.dataset.tone = tone;
  }

  function build() {
    dialog = document.createElement('dialog');
    dialog.className = 'daily-dialog data-dialog';
    dialog.id = 'dataCenterDialog';
    dialog.innerHTML = `
      <div class="daily-shell">
        <header class="daily-header">
          <div><span class="daily-kicker">BACKUP · TRASH · AUDIT</span><h2>数据、回收站与审计</h2></div>
          <button type="button" class="daily-close" aria-label="关闭" id="dataClose">×</button>
        </header>
        <div class="daily-datebar"><div class="daily-tabs">
          <button type="button" class="daily-tab active" data-tab="backup">云端备份</button>
          <button type="button" class="daily-tab" data-tab="trash">回收站</button>
          <button type="button" class="daily-tab" data-tab="audit">审计事件</button>
          <button type="button" class="daily-tab danger-tab" data-tab="danger">删除账号数据</button>
        </div></div>
        <p class="daily-message" id="dataCenterMessage" aria-live="polite"></p>
        <div class="daily-body" id="dataCenterBody"></div>
        <footer class="daily-footer">云端导出包含任务、笔记、清单、工时、计划、日报、视图、交付关联、附件元数据、收件箱和提醒；不包含密码、会话或 Token 哈希。</footer>
      </div>`;
    document.body.append(dialog);
    body = dialog.querySelector('#dataCenterBody');
    dialog.querySelector('#dataClose').addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
    dialog.querySelector('.daily-tabs').addEventListener('click', (e) => {
      const button = e.target.closest('[data-tab]');
      if (!button) return;
      tab = button.dataset.tab;
      dialog.querySelectorAll('[data-tab]').forEach((el) => el.classList.toggle('active', el === button));
      render();
      load();
    });
  }

  function render() {
    if (tab === 'backup') renderBackup();
    if (tab === 'trash') renderTrashShell();
    if (tab === 'audit') renderAuditShell();
    if (tab === 'danger') renderDanger();
  }

  function renderBackup() {
    body.innerHTML = `
      <section class="card-soft data-section">
        <h3>全量 JSON 导出</h3>
        <p>从云端数据库生成一致快照，包含关联 ID 与元数据。文件由浏览器登录会话下载。</p>
        <div class="form-actions">
          <a class="primary-link" href="/api/data/export" download="flowday-full-export.json">下载云端全量 JSON</a>
        </div>
      </section>
      <section class="card-soft data-section">
        <h3>导入恢复</h3>
        <p>选择 <code>flowday-full-export-*.json</code>。默认按稳定重映射 ID 合并/更新；替换模式会先清空当前账号的任务、工时、视图、日报、提醒和关联数据，需要二次确认。回收站状态、提醒与通知历史会恢复；已删除附件的元数据会跳过。附件二进制位于同一私有 Blob store，JSON 仅恢复元数据与对象引用，不复制文件内容。</p>
        <div class="import-controls">
          <input type="file" id="importFile" accept="application/json,.json">
          <label class="check-line"><input type="checkbox" id="importReplace"> 替换模式（先清空再恢复）</label>
          <button type="button" class="primary" id="importButton">开始导入</button>
        </div>
      </section>`;

    body.querySelector('#importButton').addEventListener('click', importFile);
  }

  async function importFile() {
    const input = body.querySelector('#importFile');
    const replace = body.querySelector('#importReplace').checked;
    const file = input.files?.[0];
    if (!file) return setMessage('请先选择 JSON 文件。', 'error');
    if (file.size > 4_000_000) return setMessage('文件超过 4MB，请先拆分或使用服务端恢复。', 'error');
    if (replace && !window.confirm('替换模式会清空当前账号现有数据后恢复，确定继续？')) return;

    const button = body.querySelector('#importButton');
    button.disabled = true;
    setMessage('正在校验并事务导入…');
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const result = await request('/api/data/import', {
        method: 'POST',
        body: JSON.stringify({ ...parsed, mode: replace ? 'replace' : 'merge', confirm: replace })
      });
      setMessage(`导入完成：${Object.entries(result.counts).map(([k, v]) => `${k} ${v}`).join(' · ')}。正在从云端重新加载任务 ID…`, 'success');
      // Import remaps IDs. Do not push the browser's old IDs immediately, or the
      // pre-import tasks would be resurrected as duplicates.
      try {
        localStorage.setItem('flowday.cloudResetAt', new Date().toISOString());
      } catch {}
      if (window.FlowdayProjects?.load) {
        await window.FlowdayProjects.load({ force: true }).catch(() => {});
      }
      if (window.FlowdayBoardActions?.reloadTasksFromCloud) {
        await window.FlowdayBoardActions.reloadTasksFromCloud();
      } else {
        window.location.reload();
      }
    } catch (error) {
      setMessage(error.message, 'error');
    } finally {
      button.disabled = false;
    }
  }

  function renderTrashShell() {
    body.innerHTML = '<div class="loading-line">加载回收站…</div>';
  }

  async function loadTrash() {
    const data = await request('/api/trash');
    if (!data.tasks.length) {
      body.innerHTML = '<div class="data-empty">回收站为空。删除的任务会先进入这里，可恢复或永久删除。</div>';
      return;
    }
    body.innerHTML = `<ul class="trash-list">${data.tasks.map((task) => `
      <li data-id="${escapeHtml(task.id)}">
        <div><strong>${escapeHtml(task.title)}</strong>
          <span>删除于 ${new Date(task.deletedAt).toLocaleString('zh-CN')}</span></div>
        <div class="row-actions">
          <button type="button" data-restore>恢复</button>
          <button type="button" class="text-danger" data-permanent>永久删除</button>
        </div>
      </li>`).join('')}</ul>`;

    body.querySelectorAll('.trash-list li').forEach((item) => {
      const id = item.dataset.id;
      item.querySelector('[data-restore]').addEventListener('click', async () => {
        await request('/api/trash', { method: 'POST', body: JSON.stringify({ action: 'restore', ids: [id] }) });
        await window.FlowdayBoard?.syncNow?.();
        await loadTrash();
        setMessage('任务已恢复。', 'success');
      });
      item.querySelector('[data-permanent]').addEventListener('click', async () => {
        if (!window.confirm('永久删除后不可恢复，关联工时和事件也会删除。确定？')) return;
        await request('/api/trash', { method: 'POST', body: JSON.stringify({ action: 'permanent', id }) });
        await window.FlowdayBoard?.syncNow?.();
        await loadTrash();
        setMessage('已永久删除。', 'success');
      });
    });
  }

  function renderAuditShell() {
    body.innerHTML = '<div class="loading-line">加载审计事件…</div>';
  }

  async function loadAudit() {
    const data = await request('/api/audit?limit=150');
    if (!data.events.length) {
      body.innerHTML = '<div class="data-empty">暂无审计事件。</div>';
      return;
    }
    body.innerHTML = `<ul class="audit-list">${data.events.map((event) => `
      <li>
        <span class="audit-action">${escapeHtml(event.action)}</span>
        <div><strong>${escapeHtml(event.entityType)}${event.entityId ? ` · ${escapeHtml(event.entityId.slice(0, 12))}` : ''}</strong>
          <code>${escapeHtml(JSON.stringify(event.metadata || {}))}</code></div>
        <time>${new Date(event.createdAt).toLocaleString('zh-CN')}</time>
      </li>`).join('')}</ul>`;
  }

  function renderDanger() {
    body.innerHTML = `
      <section class="danger-zone">
        <h3>删除账号与全部云端数据</h3>
        <p>此操作会删除用户、任务、工时、日报、视图、收件箱、提醒、Token 和关联记录；不可恢复。建议先下载全量 JSON。</p>
        <label>输入 <code>DELETE</code> 确认
          <input type="text" id="deleteConfirm" autocomplete="off" placeholder="DELETE">
        </label>
        <button type="button" class="danger-button" id="deleteAccountButton">永久删除账号数据</button>
      </section>`;
    body.querySelector('#deleteAccountButton').addEventListener('click', async (event) => {
      const value = body.querySelector('#deleteConfirm').value.trim();
      if (value !== 'DELETE') return setMessage('请输入 DELETE。', 'error');
      if (!window.confirm('最后确认：账号和数据将被永久删除。')) return;
      event.target.disabled = true;
      try {
        await request('/api/data/delete-account', { method: 'POST', body: JSON.stringify({ confirm: 'DELETE' }) });
        localStorage.clear();
        location.href = '/';
      } catch (error) {
        event.target.disabled = false;
        setMessage(error.message, 'error');
      }
    });
  }

  async function load() {
    setMessage('');
    try {
      if (tab === 'trash') await loadTrash();
      if (tab === 'audit') await loadAudit();
    } catch (error) {
      body.innerHTML = `<div class="data-empty error">${escapeHtml(error.message)}</div>`;
    }
  }

  function open() {
    if (!dialog) build();
    tab = 'backup';
    dialog.querySelectorAll('[data-tab]').forEach((el) => el.classList.toggle('active', el.dataset.tab === 'backup'));
    render();
    if (!dialog.open) dialog.showModal();
  }

  function init() {
    document.querySelector('#dataCenterButton')?.addEventListener('click', open);
    window.FlowdayDataCenter = { open };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
