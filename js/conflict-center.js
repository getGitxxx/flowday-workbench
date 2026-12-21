/* Visible sync conflict center; does not silently resurrect deleted tasks. */
(() => {
  'use strict';

  const STORAGE_KEY = 'flowday.conflictCenter.v1';

  let conflicts = load();
  let button;
  let badge;
  let dialog;
  let listElement;

  function load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((item) => item && item.id) : [];
    } catch {
      return [];
    }
  }

  function persist() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(conflicts));
    } catch {
      // Ignore quota errors; conflicts remain in memory for this session.
    }
    updateBadge();
  }

  function formatTime(value) {
    const ms = Number.isFinite(Number(value)) ? Number(value) : Date.parse(value);
    if (!Number.isFinite(ms)) return '未知时间';
    return new Date(ms).toLocaleString('zh-CN', {
      month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
    });
  }

  function updateBadge() {
    if (!button || !badge) return;
    const count = conflicts.length;
    badge.textContent = String(count);
    badge.hidden = count === 0;
    button.classList.toggle('has-conflicts', count > 0);
    button.setAttribute('aria-label', count ? `同步冲突中心，${count} 项待处理` : '同步冲突中心');
  }

  function merge(incoming = []) {
    const byId = new Map(conflicts.map((item) => [`${item.reason}:${item.id}`, item]));
    for (const conflict of incoming) {
      if (!conflict?.id) continue;
      const key = `${conflict.reason || 'stale'}:${conflict.id}`;
      const previous = byId.get(key);
      byId.set(key, {
        id: conflict.id,
        reason: conflict.reason || 'stale',
        deleted: Boolean(conflict.deleted),
        serverTask: conflict.task || conflict.serverTask || previous?.serverTask || null,
        localTask: conflict.localTask || previous?.localTask || null,
        serverUpdatedAt: conflict.serverUpdatedAt || previous?.serverUpdatedAt || null,
        detectedAt: previous?.detectedAt || new Date().toISOString()
      });
    }
    conflicts = [...byId.values()];
    persist();
    renderList();
    window.dispatchEvent(new CustomEvent('flowday:conflicts-changed', {
      detail: { count: conflicts.length, conflicts: conflicts.map(({ localTask, ...rest }) => rest) }
    }));
  }

  function dismiss(key) {
    conflicts = conflicts.filter((item) => keyOf(item) !== key);
    persist();
    renderList();
  }

  function keyOf(item) {
    return `${item.reason}:${item.id}`;
  }

  async function keepLocal(item, buttonElement) {
    const snapshot = item.localTask;
    if (!snapshot) {
      item.error = '本机快照已不可用；请取消并从备份恢复，或使用云端版本。';
      renderList();
      return;
    }

    if (buttonElement) buttonElement.disabled = true;
    try {
      await window.FlowdayBoardActions?.resolveConflictKeepLocal?.(snapshot);
      dismiss(keyOf(item));
    } catch (error) {
      item.error = error?.message || '重新提交失败，请稍后重试。';
      if (buttonElement) buttonElement.disabled = false;
      renderList();
    }
  }

  function renderList() {
    if (!listElement) return;
    listElement.replaceChildren();

    if (!conflicts.length) {
      const empty = document.createElement('p');
      empty.className = 'conflict-empty';
      empty.textContent = '当前没有冲突。旧版本提交或云端删除会在这里等待选择，不会被静默覆盖或复活。';
      listElement.append(empty);
      updateBadge();
      return;
    }

    for (const item of conflicts) {
      const title = item.localTask?.title
        || item.serverTask?.title
        || '未命名任务';
      const card = document.createElement('article');
      card.className = `conflict-card${item.deleted ? ' is-deleted' : ''}`;

      const head = document.createElement('div');
      head.className = 'conflict-head';
      const titleElement = document.createElement('h4');
      titleElement.textContent = title;
      const badgeElement = document.createElement('span');
      badgeElement.className = 'conflict-reason';
      badgeElement.textContent = item.deleted ? '云端已删除' : '云端有更新';
      head.append(titleElement, badgeElement);

      const meta = document.createElement('p');
      meta.className = 'conflict-meta';
      meta.textContent = item.deleted
        ? `云端删除时间：${formatTime(item.serverUpdatedAt)}；本机保留有未同步修改。`
        : `本机更新：${formatTime(item.localTask?.updatedAt)} · 云端更新：${formatTime(item.serverUpdatedAt || item.serverTask?.updatedAt)}`;

      const error = document.createElement('p');
      error.className = 'conflict-error';
      error.hidden = !item.error;
      error.textContent = item.error || '';

      const actions = document.createElement('div');
      actions.className = 'conflict-actions';

      if (item.deleted) {
        const recreate = document.createElement('button');
        recreate.type = 'button';
        recreate.className = 'btn btn-primary';
        recreate.textContent = '重新创建并保留本机版本';
        recreate.addEventListener('click', () => keepLocal(item, recreate));

        const abandon = document.createElement('button');
        abandon.type = 'button';
        abandon.className = 'btn btn-quiet';
        abandon.textContent = '放弃本机修改';
        abandon.addEventListener('click', () => dismiss(keyOf(item)));
        actions.append(recreate, abandon);
      } else {
        const useCloud = document.createElement('button');
        useCloud.type = 'button';
        useCloud.className = 'btn btn-quiet';
        useCloud.textContent = '使用云端版本';
        useCloud.addEventListener('click', () => dismiss(keyOf(item)));

        const keep = document.createElement('button');
        keep.type = 'button';
        keep.className = 'btn btn-primary';
        keep.textContent = '保留本机版本并提交';
        keep.addEventListener('click', () => keepLocal(item, keep));
        actions.append(useCloud, keep);
      }

      card.append(head, meta, error, actions);
      listElement.append(card);
    }

    updateBadge();
  }

  function ensureDialog() {
    if (dialog) return dialog;
    dialog = document.createElement('dialog');
    dialog.id = 'conflictDialog';
    dialog.className = 'conflict-dialog';
    dialog.innerHTML = `
      <div class="conflict-shell">
        <header class="conflict-header">
          <div>
            <span class="eyebrow">SYNC CONFLICTS</span>
            <h2>同步冲突中心</h2>
          </div>
          <button type="button" class="icon-btn" data-close aria-label="关闭">×</button>
        </header>
        <p class="conflict-intro">云端版本较新或任务已在其他设备删除。请逐项选择；处理前不会用旧载荷覆盖云端，也不会静默复活已删除任务。</p>
        <div class="conflict-list" id="conflictList"></div>
      </div>
    `;
    document.body.append(dialog);
    listElement = dialog.querySelector('#conflictList');
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog || event.target.closest('[data-close]')) dialog.close();
    });
    renderList();
    return dialog;
  }

  function open() {
    ensureDialog();
    if (!dialog.open) dialog.showModal();
    renderList();
  }

  function initButton() {
    const actions = document.querySelector('.view-bar-actions');
    if (!actions || button) return;
    button = document.createElement('button');
    button.type = 'button';
    button.className = 'view-bar-button conflict-center-button';
    button.id = 'conflictCenterButton';
    button.innerHTML = '同步冲突<span class="conflict-count-badge" hidden>0</span>';
    button.addEventListener('click', open);
    const saveViewButton = document.querySelector('#saveViewButton');
    if (saveViewButton) actions.insertBefore(button, saveViewButton);
    else actions.append(button);
    badge = button.querySelector('.conflict-count-badge');
    updateBadge();
  }

  window.FlowdayConflictCenter = {
    report: merge,
    open,
    conflicts: () => conflicts.map((item) => ({ ...item })),
    dismiss,
    key: STORAGE_KEY
  };

  function init() {
    initButton();
    renderList();
    if (conflicts.length) updateBadge();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
