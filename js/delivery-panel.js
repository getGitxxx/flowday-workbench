const dialog = document.querySelector('#taskDialog');
const actions = dialog?.querySelector('.dialog-actions');
const githubPanel = document.querySelector('#githubPanel');

const STATE_LABELS = {
  READY: '已就绪',
  BUILDING: '构建中',
  QUEUED: '排队中',
  INITIALIZING: '初始化',
  ERROR: '失败',
  CANCELED: '已取消',
  CANCELLED: '已取消'
};

let summary = { tasks: {} };
let summaryRequest = null;
let currentTaskId = null;

function request(path) {
  return window.FlowdayAuth.request(path);
}

function stateLabel(state) {
  return STATE_LABELS[String(state || '').toUpperCase()] || state || '未知';
}

function shortSha(sha) {
  return String(sha || '').slice(0, 7);
}

function formatTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function deploymentTone(state) {
  const normalized = String(state || '').toUpperCase();
  if (normalized === 'READY') return 'success';
  if (normalized === 'ERROR' || normalized === 'FAILED') return 'error';
  if (normalized === 'CANCELED' || normalized === 'CANCELLED') return 'muted';
  return 'pending';
}

async function loadSummary(force = false) {
  if (summaryRequest && !force) return summaryRequest;
  summaryRequest = request('/api/delivery/summary')
    .then((response) => response.ok ? response.json() : { tasks: {} })
    .then((data) => {
      summary = data || { tasks: {} };
      renderCardBadges();
      return summary;
    })
    .catch(() => summary)
    .finally(() => {
      window.setTimeout(() => { summaryRequest = null; }, 10_000);
    });
  return summaryRequest;
}

function badgeElement({ label, title, url, tone = 'muted' }) {
  const tag = url ? document.createElement('a') : document.createElement('span');
  tag.className = `delivery-badge is-${tone}`;
  tag.textContent = label;
  tag.title = title || label;
  if (url) {
    tag.href = url;
    tag.target = '_blank';
    tag.rel = 'noopener noreferrer';
  }
  return tag;
}

function renderCardBadges() {
  document.querySelectorAll('[data-delivery-task]').forEach((container) => {
    const taskId = container.dataset.deliveryTask;
    const data = summary.tasks?.[taskId];
    container.replaceChildren();
    if (!data) return;

    const production = data.deployments?.find((item) => item.environment === 'production');
    const preview = data.deployments?.find((item) => item.environment === 'preview');
    const deployment = production || preview;
    const failedCheck = data.checks?.find((check) => {
      const conclusion = String(check.conclusion || '').toLowerCase();
      return ['failure', 'failed', 'cancelled', 'timed_out'].includes(conclusion);
    });

    if (deployment) {
      const envLabel = deployment.environment === 'production' ? '生产' : 'Preview';
      container.append(badgeElement({
        label: `${envLabel} · ${stateLabel(deployment.state)}${deployment.commitSha ? ` ${shortSha(deployment.commitSha)}` : ''}`,
        title: `${deployment.commitSha || ''}\n同步于 ${formatTime(deployment.syncedAt)}`,
        url: deployment.url,
        tone: deploymentTone(deployment.state)
      }));
    }

    if (preview && production) {
      container.append(badgeElement({
        label: 'Preview',
        title: '打开 Preview 部署',
        url: preview.url,
        tone: deploymentTone(preview.state)
      }));
    }

    if (failedCheck) {
      container.append(badgeElement({
        label: `CI · ${failedCheck.name || '失败'}`,
        title: failedCheck.name || 'CI 检查失败',
        url: failedCheck.url,
        tone: 'error'
      }));
    }
  });
}

function buildDetailPanel() {
  if (!dialog || !actions || document.querySelector('#deliveryPanel')) return null;

  const panel = document.createElement('section');
  panel.className = 'delivery-panel';
  panel.id = 'deliveryPanel';
  panel.hidden = true;
  panel.innerHTML = `
    <div class="delivery-head">
      <div>
        <p class="delivery-eyebrow">CI / DEPLOYMENT</p>
        <h3>交付状态</h3>
      </div>
      <button class="delivery-refresh" id="deliveryRefresh" type="button">刷新</button>
    </div>
    <div class="delivery-list" id="deliveryList"></div>
    <div class="delivery-complete-row" id="deliveryCompleteRow" hidden>
      <span>生产部署已成功，可将任务标记完成。</span>
      <button class="btn btn-primary delivery-complete-button" id="deliveryCompleteButton" type="button">标记完成</button>
    </div>
    <p class="delivery-message" id="deliveryMessage" role="status"></p>
  `;

  if (githubPanel) githubPanel.after(panel);
  else actions.before(panel);

  panel.querySelector('#deliveryRefresh').addEventListener('click', () => currentTaskId && loadDetail(currentTaskId, true));
  panel.querySelector('#deliveryCompleteButton').addEventListener('click', () => {
    if (!currentTaskId || !window.FlowdayBoardActions?.moveTask) return;
    window.FlowdayBoardActions.moveTask(currentTaskId, 'done');
    const button = panel.querySelector('#deliveryCompleteButton');
    button.disabled = true;
    button.textContent = '已标记完成';
    completeRow.hidden = true;
    panel.querySelector('#deliveryMessage').textContent = '任务已完成；关闭编辑窗口后自动同步。';
    loadSummary(true);
  });

  return panel;
}

const panel = buildDetailPanel();
const list = panel?.querySelector('#deliveryList');
const message = panel?.querySelector('#deliveryMessage');
const completeRow = panel?.querySelector('#deliveryCompleteRow');

function renderDetail(data) {
  if (!list) return;
  list.replaceChildren();

  const deployments = data.deployments || [];
  const checks = data.checks || [];

  if (!deployments.length && !checks.length) {
    const empty = document.createElement('p');
    empty.className = 'delivery-empty';
    empty.textContent = '关联 PR 合并并部署后，这里会显示 Preview、生产部署和 CI 状态。';
    list.append(empty);
  }

  deployments.slice(0, 6).forEach((deployment) => {
    const row = document.createElement('article');
    row.className = `delivery-row is-${deploymentTone(deployment.state)}`;

    const main = document.createElement('div');
    const title = document.createElement('p');
    title.className = 'delivery-title';
    title.textContent = `${deployment.environment === 'production' ? '生产环境' : 'Preview'} · ${stateLabel(deployment.state)}`;
    const meta = document.createElement('span');
    meta.className = 'delivery-meta';
    meta.textContent = `${shortSha(deployment.commitSha)} · ${formatTime(deployment.readyAt || deployment.syncedAt)}`;
    main.append(title, meta);

    const links = document.createElement('div');
    links.className = 'delivery-links';
    if (deployment.url) {
      const visit = document.createElement('a');
      visit.href = deployment.url;
      visit.target = '_blank';
      visit.rel = 'noopener noreferrer';
      visit.textContent = deployment.environment === 'production' ? '打开站点' : 'Preview';
      links.append(visit);
    }
    if (deployment.inspectorUrl) {
      const logs = document.createElement('a');
      logs.href = deployment.inspectorUrl;
      logs.target = '_blank';
      logs.rel = 'noopener noreferrer';
      logs.textContent = '部署日志';
      links.append(logs);
    }

    row.append(main, links);
    list.append(row);
  });

  checks.slice(0, 8).forEach((check) => {
    const failed = ['failure', 'cancelled', 'timed_out'].includes(String(check.conclusion || '').toLowerCase());
    const row = document.createElement('article');
    row.className = `delivery-row is-${failed ? 'error' : 'success'}`;
    const main = document.createElement('div');
    const title = document.createElement('p');
    title.className = 'delivery-title';
    title.textContent = `CI · ${check.name}`;
    const meta = document.createElement('span');
    meta.className = 'delivery-meta';
    meta.textContent = `${check.conclusion || check.status || 'unknown'} · ${formatTime(check.completedAt)}`;
    main.append(title, meta);

    if (check.url) {
      const link = document.createElement('a');
      link.href = check.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = '检查详情';
      const links = document.createElement('div');
      links.className = 'delivery-links';
      links.append(link);
      row.append(main, links);
    } else {
      row.append(main);
    }

    list.append(row);
  });

  const currentTask = window.FlowdayBoardActions?.getTasks?.().find((task) => task.id === currentTaskId);
  if (completeRow) {
    completeRow.hidden = !data.canComplete || currentTask?.status === 'done';
  }
  if (message) {
    message.textContent = data.syncedAt ? `状态同步于 ${formatTime(data.syncedAt)}` : '';
  }
}

async function loadDetail(taskId, manual = false) {
  if (!taskId) return;
  if (manual && message) message.textContent = '正在刷新部署状态…';

  try {
    const response = await request(`/api/delivery?taskId=${encodeURIComponent(taskId)}`);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (message) {
        message.dataset.tone = 'error';
        message.textContent = data?.error?.message || '交付状态加载失败。';
      }
      return;
    }
    renderDetail(data);
  } catch {
    if (message) {
      message.dataset.tone = 'error';
      message.textContent = '网络异常，暂时无法加载部署状态。';
    }
  }
}

if (dialog && panel) {
  new MutationObserver(() => {
    if (!dialog.open || dialog.dataset.mode !== 'edit') {
      panel.hidden = true;
      currentTaskId = null;
      return;
    }

    currentTaskId = dialog.dataset.taskId || null;
    panel.hidden = false;
    loadDetail(currentTaskId);
    loadSummary(true);
  }).observe(dialog, { attributes: true, attributeFilter: ['open', 'data-task-id', 'data-mode'] });
}

window.addEventListener('flowday:board-rendered', () => {
  renderCardBadges();
  loadSummary();
});

window.setInterval(() => {
  if (!document.hidden) loadSummary(true);
}, 60_000);

loadSummary(true);
