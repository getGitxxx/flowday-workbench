/* Offline-first quick capture outbox with idempotent replay. */
(() => {
  'use strict';

  const STORAGE_KEY = 'flowday.captureOutbox.v1';
  const MAX_ITEMS = 100;

  const legacyItems = load(STORAGE_KEY);
  let legacyConsumed = false;

  const state = {
    userId: null,
    items: legacyItems,
    processing: false,
    online: navigator.onLine,
    lastInfo: ''
  };

  function storageKey() {
    return state.userId ? `${STORAGE_KEY}:${state.userId}` : STORAGE_KEY;
  }

  function load(key = storageKey()) {
    try {
      const raw = localStorage.getItem(key);
      const parsed = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((item) => item && typeof item.clientNonce === 'string' && typeof item.text === 'string');
    } catch {
      return [];
    }
  }

  let button;
  let badge;
  let dialog;
  let listElement;
  let statusElement;
  let textarea;

  function switchUser(userId) {
    const nextUserId = userId ? String(userId) : null;
    if (nextUserId === state.userId) return;

    const previousGlobalKey = STORAGE_KEY;
    const targetKey = nextUserId ? `${STORAGE_KEY}:${nextUserId}` : previousGlobalKey;
    const targetItems = load(targetKey);
    const knownNonces = new Set(targetItems.map((item) => item.clientNonce));
    const merged = [...targetItems];

    // Migrate the pre-account-scoped global queue only for the first account
    // authenticated in this page session. Later account switches must load
    // only the target account's queue, not the previous user's in-memory items.
    if (nextUserId && !legacyConsumed) {
      for (const item of legacyItems) {
        if (!knownNonces.has(item.clientNonce)) {
          merged.push(item);
          knownNonces.add(item.clientNonce);
        }
      }
      legacyConsumed = true;
      try {
        localStorage.removeItem(previousGlobalKey);
      } catch {}
    }

    state.userId = nextUserId;
    state.items = merged;
    persist();
    renderList();
    window.dispatchEvent(new CustomEvent('flowday:capture-queue-changed', {
      detail: { count: state.items.length }
    }));
    if (navigator.onLine && window.FlowdayAuth?.getUser?.() && state.items.length) {
      processQueue();
    }
  }

  function persist() {
    try {
      localStorage.setItem(storageKey(), JSON.stringify(state.items));
    } catch {
      // Storage full/unavailable: keep in-memory queue for this session.
    }
    updateBadge();
  }

  function updateBadge() {
    if (!badge) return;
    const count = state.items.length;
    badge.textContent = String(count);
    badge.hidden = count === 0;
    button?.classList.toggle('has-queue', count > 0);
    button?.setAttribute('aria-label', count ? `快速捕获，${count} 条待同步` : '快速捕获');
  }

  function setStatus(message, tone = 'muted') {
    state.lastInfo = message;
    if (statusElement) {
      statusElement.textContent = message;
      statusElement.dataset.tone = tone;
    }
  }

  function makeNonce() {
    if (window.crypto?.randomUUID) return window.crypto.randomUUID();
    return `nonce_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
  }

  function enqueue(text, sourceUrl = '', options = {}) {
    const trimmed = String(text || '').trim().slice(0, 20_000);
    if (!trimmed) return null;

    const existing = options.clientNonce
      ? state.items.find((item) => item.clientNonce === options.clientNonce)
      : null;
    if (existing) return existing;

    const item = {
      clientNonce: options.clientNonce || makeNonce(),
      text: trimmed,
      sourceUrl: String(sourceUrl || '').slice(0, 2000),
      createdAt: options.createdAt || new Date().toISOString(),
      attempts: 0,
      lastError: '',
      authRequired: false
    };
    state.items.unshift(item);
    if (state.items.length > MAX_ITEMS) state.items.length = MAX_ITEMS;
    persist();
    renderList();
    window.dispatchEvent(new CustomEvent('flowday:capture-queue-changed', {
      detail: { count: state.items.length }
    }));
    return item;
  }

  function remove(nonce) {
    state.items = state.items.filter((item) => item.clientNonce !== nonce);
    persist();
    renderList();
    window.dispatchEvent(new CustomEvent('flowday:capture-queue-changed', {
      detail: { count: state.items.length }
    }));
  }

  async function sendItem(item) {
    if (!window.FlowdayAuth?.request) {
      throw new Error('AUTH_NOT_READY');
    }

    const response = await window.FlowdayAuth.request('/api/capture', {
      method: 'POST',
      body: JSON.stringify({
        text: item.text,
        url: item.sourceUrl || undefined,
        clientNonce: item.clientNonce,
        sourceType: 'pwa-offline-queue',
        clientCreatedAt: item.createdAt
      })
    });

    if (response.status === 401) {
      item.authRequired = true;
      const error = new Error('UNAUTHORIZED');
      error.authRequired = true;
      throw error;
    }

    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      const error = new Error(data?.error?.message || `捕获失败（${response.status}）`);
      error.status = response.status;
      error.retryable = response.status >= 500 || response.status === 408 || response.status === 429;
      throw error;
    }

    return response.json().catch(() => ({}));
  }

  async function processQueue({ manual = false } = {}) {
    if (state.processing) return { processing: true };
    if (!navigator.onLine) {
      setStatus(`离线中：${state.items.length} 条仅保存在本设备，联网后自动重放。`, 'warning');
      return { offline: true };
    }
    if (!state.items.length) {
      setStatus('队列已清空。', 'success');
      renderList();
      return { processed: 0 };
    }

    state.processing = true;
    setStatus(`正在重放 ${state.items.length} 条捕获…`, 'pending');
    let success = 0;
    let failed = 0;
    let authRequired = false;

    // Send oldest first to preserve capture order.
    const queue = [...state.items].reverse();
    for (const item of queue) {
      item.attempts += 1;
      try {
        await sendItem(item);
        remove(item.clientNonce);
        success += 1;
      } catch (error) {
        failed += 1;
        item.lastError = error.message || '发送失败';
        item.authRequired = Boolean(error.authRequired || error.message === 'UNAUTHORIZED');
        authRequired = authRequired || item.authRequired;
        persist();
        if (error.authRequired || error.message === 'UNAUTHORIZED') break;
        // Keep order and stop on first network/server failure; online event or manual retry resumes.
        if (error.retryable !== false) break;
      }
    }

    state.processing = false;
    renderList();

    if (authRequired) {
      setStatus('登录已过期，请重新登录后点击“重试全部”。捕获内容仍保留在本设备。', 'error');
    } else if (failed) {
      setStatus(`已发送 ${success} 条，${state.items.length} 条失败并保留在本设备，可手动重试。`, 'warning');
    } else if (success) {
      setStatus(`已同步 ${success} 条捕获。`, 'success');
      window.FlowdayBoard?.syncNow?.().catch?.(() => {});
    } else if (manual) {
      setStatus('暂时无法发送，请稍后重试。', 'warning');
    }

    window.dispatchEvent(new CustomEvent('flowday:capture-queue-processed', {
      detail: { success, failed, remaining: state.items.length }
    }));
    return { success, failed, remaining: state.items.length };
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[char]));
  }

  function renderList() {
    if (!listElement) return;
    if (!state.items.length) {
      listElement.innerHTML = '<li class="capture-queue-empty">没有待同步捕获。离线提交会先保存在这里，不会谎称已入库。</li>';
      updateBadge();
      return;
    }

    listElement.replaceChildren(...state.items.map((item) => {
      const li = document.createElement('li');
      li.className = 'capture-queue-item';
      li.dataset.nonce = item.clientNonce;
      li.innerHTML = `
        <p class="capture-item-text">${escapeHtml(item.text)}</p>
        <div class="capture-item-meta">
          <span>${new Date(item.createdAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</span>
          ${item.attempts ? `<span>尝试 ${item.attempts} 次</span>` : ''}
          ${item.authRequired ? '<span class="capture-error">需要重新登录</span>' : item.lastError ? `<span class="capture-error">${escapeHtml(item.lastError)}</span>` : '<span>等待发送</span>'}
        </div>
        <div class="capture-item-actions">
          <button type="button" data-retry>重试</button>
          <button type="button" class="danger-text" data-remove>删除本机记录</button>
        </div>
      `;
      li.querySelector('[data-retry]').addEventListener('click', () => {
        if (!navigator.onLine) {
          setStatus('设备仍处于离线状态。', 'warning');
          return;
        }
        processQueue({ manual: true });
      });
      li.querySelector('[data-remove]').addEventListener('click', () => remove(item.clientNonce));
      return li;
    }));
    updateBadge();
  }

  function ensureDialog() {
    if (dialog) return dialog;

    dialog = document.createElement('dialog');
    dialog.id = 'captureDialog';
    dialog.className = 'capture-dialog';
    dialog.innerHTML = `
      <div class="capture-shell">
        <header class="capture-header">
          <div>
            <span class="eyebrow">QUICK CAPTURE</span>
            <h2>快速捕获</h2>
          </div>
          <button type="button" class="icon-btn" data-close aria-label="关闭">×</button>
        </header>
        <form id="captureForm">
          <textarea id="captureText" rows="4" maxlength="20000" placeholder="记下任务、链接或想法；离线时会安全保存在本设备。" required></textarea>
          <input id="captureSourceUrl" type="hidden">
          <div class="capture-form-actions">
            <button class="btn btn-primary" type="submit" id="captureSubmit">保存并发送</button>
            <span class="capture-hint" id="captureOnlineHint"></span>
          </div>
        </form>
        <div class="capture-queue-head">
          <h3>本机待同步</h3>
          <button type="button" id="captureRetryAll">全部重试</button>
        </div>
        <ul class="capture-queue-list" id="captureQueueList"></ul>
        <p class="capture-status" id="captureStatus" role="status" aria-live="polite"></p>
      </div>
    `;
    document.body.append(dialog);

    listElement = dialog.querySelector('#captureQueueList');
    statusElement = dialog.querySelector('#captureStatus');
    textarea = dialog.querySelector('#captureText');

    dialog.addEventListener('click', (event) => {
      if (event.target === dialog || event.target.closest('[data-close]')) dialog.close();
    });

    dialog.querySelector('#captureForm').addEventListener('submit', async (event) => {
      event.preventDefault();
      const text = textarea.value.trim();
      if (!text) return;

      const sourceUrl = dialog.querySelector('#captureSourceUrl').value;
      const item = enqueue(text, sourceUrl);
      textarea.value = '';
      dialog.querySelector('#captureSourceUrl').value = '';

      if (navigator.onLine && window.FlowdayAuth?.getUser?.()) {
        setStatus('正在发送…', 'pending');
        const result = await processQueue({ manual: true });
        if (!result.failed && !result.remaining) {
          dialog.close();
        }
      } else {
        setStatus('已保存在本设备，尚未发送到云端；联网并登录后自动重放。', 'warning');
      }
    });

    dialog.querySelector('#captureRetryAll').addEventListener('click', () => {
      processQueue({ manual: true });
    });

    renderList();
    updateOnlineHint();
    return dialog;
  }

  function openDialog({ text = '', sourceUrl = '' } = {}) {
    ensureDialog();
    if (!dialog.open) dialog.showModal();
    textarea.value = text;
    dialog.querySelector('#captureSourceUrl').value = sourceUrl;
    updateOnlineHint();
    renderList();
    if (state.items.length) {
      setStatus(navigator.onLine
        ? `有 ${state.items.length} 条待同步捕获。`
        : `离线中：${state.items.length} 条仅保存在本设备。`, navigator.onLine ? 'muted' : 'warning');
    } else {
      setStatus(navigator.onLine ? '在线：提交后直接写入云端。' : '离线：提交后仅保存到本设备。', navigator.onLine ? 'success' : 'warning');
    }
    window.setTimeout(() => textarea.focus(), 60);
  }

  function updateOnlineHint() {
    const hint = dialog?.querySelector('#captureOnlineHint');
    if (!hint) return;
    hint.textContent = navigator.onLine ? '当前在线' : '当前离线 · 仅存本设备';
    hint.dataset.online = String(navigator.onLine);
  }

  function init() {
    button = document.querySelector('#quickCaptureButton');
    badge = document.querySelector('#captureQueueBadge');
    button?.addEventListener('click', () => openDialog());
    updateBadge();

    window.addEventListener('online', () => {
      state.online = true;
      updateOnlineHint();
      setStatus('网络已恢复，开始重放捕获…', 'success');
      processQueue();
    });

    window.addEventListener('offline', () => {
      state.online = false;
      updateOnlineHint();
      setStatus(`离线中：${state.items.length} 条仅保存在本设备。`, 'warning');
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && navigator.onLine && state.items.length) {
        processQueue();
      }
    });

    // Replay after auth restore and isolate the outbox by account.
    window.addEventListener('flowday:authenticated', (event) => {
      switchUser(event.detail?.user?.id);
      if (navigator.onLine && state.items.length) processQueue();
    });

    const params = new URLSearchParams(location.search);
    if (params.get('quickCapture') === '1') {
      const url = new URL(location.href);
      url.searchParams.delete('quickCapture');
      history.replaceState({}, '', url);
      const tryOpen = () => {
        if (window.FlowdayAuth?.getUser?.()) openDialog();
        else setTimeout(tryOpen, 300);
      };
      tryOpen();
    }
  }

  window.FlowdayOfflineQueue = {
    enqueue,
    processQueue,
    open: openDialog,
    items: () => state.items.slice(),
    count: () => state.items.length,
    key: storageKey,
    baseKey: STORAGE_KEY,
    switchUser
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
