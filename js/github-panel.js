const dialog = document.querySelector('#taskDialog');
const form = dialog?.querySelector('#taskForm');
const actions = dialog?.querySelector('.dialog-actions');

if (!dialog || !form || !actions) {
  // Task dialog is required for the GitHub panel.
} else {
  const panel = document.createElement('section');
  panel.className = 'github-panel';
  panel.id = 'githubPanel';
  panel.hidden = true;
  panel.innerHTML = `
    <div class="gh-head">
      <div>
        <p class="gh-eyebrow">GITHUB</p>
        <h3>Issue / PR 关联</h3>
      </div>
      <div class="gh-repo-field">
        <label for="ghRepoInput">仓库</label>
        <input id="ghRepoInput" type="text" value="getGitxxx/flowday-workbench"
               placeholder="owner/repo" autocomplete="off" spellcheck="false">
      </div>
    </div>

    <div class="gh-links" id="ghLinks" aria-live="polite"></div>

    <form class="gh-search-form" id="ghSearchForm">
      <input id="ghQueryInput" type="text" maxlength="200" autocomplete="off"
             placeholder="粘贴 Issue/PR 链接、owner/repo#123，或输入关键词">
      <button class="gh-search-button" type="submit">搜索</button>
    </form>
    <div class="gh-results" id="ghResults"></div>
    <p class="gh-message" id="ghMessage" role="status"></p>

    <div class="gh-write-actions">
      <button class="gh-text-button" id="ghBranchButton" type="button">为任务创建分支</button>
      <a class="gh-text-link" id="ghNewIssueLink" target="_blank" rel="noopener noreferrer">新建 Issue</a>
      <a class="gh-text-link" id="ghNewPrLink" target="_blank" rel="noopener noreferrer">新建 PR</a>
    </div>
  `;
  actions.before(panel);

  const repoInput = panel.querySelector('#ghRepoInput');
  const queryInput = panel.querySelector('#ghQueryInput');
  const searchForm = panel.querySelector('#ghSearchForm');
  const linksContainer = panel.querySelector('#ghLinks');
  const resultsContainer = panel.querySelector('#ghResults');
  const message = panel.querySelector('#ghMessage');
  const branchButton = panel.querySelector('#ghBranchButton');
  const newIssueLink = panel.querySelector('#ghNewIssueLink');
  const newPrLink = panel.querySelector('#ghNewPrLink');

  const REPO_STORAGE_KEY = 'flowday.github.repo.v1';
  let currentTaskId = null;
  let searchTimer = null;

  try {
    const savedRepo = localStorage.getItem(REPO_STORAGE_KEY);
    if (savedRepo) repoInput.value = savedRepo;
  } catch {}

  function repo() {
    return repoInput.value.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/$/, '');
  }

  function saveRepo() {
    try {
      localStorage.setItem(REPO_STORAGE_KEY, repo());
    } catch {}
    updateCreateLinks();
  }

  repoInput.addEventListener('change', saveRepo);

  function setMessage(text, tone = 'muted') {
    message.textContent = text || '';
    message.dataset.tone = tone;
  }

  function formatTime(value) {
    if (!value) return '尚未同步';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '最近同步未知';
    return `最近同步 ${date.toLocaleString('zh-CN', {
      month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
    })}`;
  }

  function githubRequest(path, options = {}) {
    return window.FlowdayAuth.request(path, options);
  }

  function stateLabel(state, type) {
    if (state === 'merged') return '已合并';
    if (state === 'closed') return '已关闭';
    if (state === 'open') return type === 'pull_request' ? '打开中 PR' : '打开中 Issue';
    return state || '未知';
  }

  function createIconLink(item) {
    const link = document.createElement('a');
    link.href = item.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.className = 'gh-item-link';
    link.textContent = item.number ? `${item.repo || ''} #${item.number}` : (item.repo || 'GitHub');
    return link;
  }

  function renderLinks(links = []) {
    linksContainer.replaceChildren();

    if (!links.length) {
      const empty = document.createElement('p');
      empty.className = 'gh-empty';
      empty.textContent = '还没有关联 Issue 或 PR。';
      linksContainer.append(empty);
      return;
    }

    links.forEach((item) => {
      const row = document.createElement('article');
      row.className = `gh-link-row gh-state-${item.state || 'unknown'}`;

      const main = document.createElement('div');
      main.className = 'gh-link-main';

      const top = document.createElement('div');
      top.className = 'gh-link-top';
      const type = document.createElement('span');
      type.className = 'gh-type-badge';
      type.textContent = item.type === 'pull_request' ? 'PR' : 'Issue';
      const titleLink = document.createElement('a');
      titleLink.href = item.url || '#';
      titleLink.target = '_blank';
      titleLink.rel = 'noopener noreferrer';
      titleLink.textContent = item.title || `${item.repo}#${item.number}`;
      top.append(type, titleLink);

      const meta = document.createElement('div');
      meta.className = 'gh-link-meta';
      const state = document.createElement('span');
      state.className = `gh-state-dot is-${item.state || 'unknown'}`;
      state.textContent = stateLabel(item.state, item.type);
      const syncTime = document.createElement('time');
      syncTime.dateTime = item.lastSyncedAt || '';
      syncTime.textContent = formatTime(item.lastSyncedAt);
      meta.append(state, syncTime);

      main.append(top, meta);

      const unlink = document.createElement('button');
      unlink.type = 'button';
      unlink.className = 'gh-unlink-button';
      unlink.textContent = '移除';
      unlink.setAttribute('aria-label', `移除关联 ${item.title || item.number}`);
      unlink.addEventListener('click', () => removeLink(item.id));

      row.append(main, unlink);
      linksContainer.append(row);
    });
  }

  async function loadLinks() {
    if (!currentTaskId) return;
    try {
      const response = await githubRequest(`/api/github/links?taskId=${encodeURIComponent(currentTaskId)}`);
      if (!response.ok) throw new Error('LINKS_LOAD_FAILED');
      const data = await response.json();
      renderLinks(data.links || []);
    } catch {
      linksContainer.replaceChildren();
      const error = document.createElement('p');
      error.className = 'gh-empty is-error';
      error.textContent = '关联记录加载失败，稍后可重试。';
      linksContainer.append(error);
    }
  }

  function renderResults(items = []) {
    resultsContainer.replaceChildren();
    if (!items.length) {
      const empty = document.createElement('p');
      empty.className = 'gh-result-empty';
      empty.textContent = '没有匹配的 Issue 或 PR。';
      resultsContainer.append(empty);
      return;
    }

    items.slice(0, 8).forEach((item) => {
      const row = document.createElement('div');
      row.className = 'gh-result-row';

      const main = document.createElement('div');
      main.className = 'gh-result-main';
      const title = document.createElement('p');
      title.textContent = item.title;
      const meta = document.createElement('span');
      meta.textContent = `${item.repoFullName || item.repo || ''} #${item.number || ''} · ${stateLabel(item.state, item.objectType || item.type)}`;
      main.append(title, meta);

      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'gh-link-button';
      button.textContent = '关联';
      button.addEventListener('click', () => linkObject(item, button));

      row.append(main, button);
      resultsContainer.append(row);
    });
  }

  async function searchGitHub(event) {
    event.preventDefault();
    const q = queryInput.value.trim();
    if (!q) return;

    setMessage('正在搜索 GitHub…');
    resultsContainer.replaceChildren();

    const params = new URLSearchParams({ q, repo: repo() });
    try {
      const response = await githubRequest(`/api/github/search?${params}`);
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const code = data?.error?.code;
        if (code === 'GITHUB_NOT_CONFIGURED') {
          setMessage('服务端尚未配置 GITHUB_TOKEN。请在 Vercel 写入 Token 后重新部署；Webhook 与关联数据仍可在配置后恢复。', 'error');
        } else if (code === 'GITHUB_RATE_LIMITED') {
          setMessage(`GitHub 限流${data?.error?.details?.resetAt ? `，重置时间 ${new Date(data.error.details.resetAt).toLocaleTimeString('zh-CN')}` : '，请稍后重试'}。`, 'error');
        } else {
          setMessage(data?.error?.message || 'GitHub 搜索失败。', 'error');
        }
        return;
      }

      renderResults(data.items || []);
      setMessage(data.items?.length ? `找到 ${data.items.length} 个结果` : '没有结果');
    } catch {
      setMessage('网络异常，暂时无法访问 GitHub 搜索。', 'error');
    }
  }

  async function linkObject(item, button) {
    if (!currentTaskId) return;
    button.disabled = true;
    try {
      const response = await githubRequest('/api/github/links', {
        method: 'POST',
        body: JSON.stringify({
          taskId: currentTaskId,
          repo: repo(),
          object: {
            externalId: item.externalId,
            objectType: item.objectType,
            repoFullName: item.repoFullName,
            number: item.number,
            title: item.title,
            state: item.state,
            url: item.url,
            commitSha: item.commitSha,
            externalUpdatedAt: item.externalUpdatedAt,
            payload: item.payload
          }
        })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setMessage(data?.error?.message || '关联失败。', 'error');
        button.disabled = false;
        return;
      }
      renderLinks(data.links || []);
      resultsContainer.replaceChildren();
      queryInput.value = '';
      setMessage('关联已保存并同步到云端。', 'success');
    } catch {
      setMessage('网络异常，关联未保存。', 'error');
      button.disabled = false;
    }
  }

  async function removeLink(externalObjectId) {
    if (!currentTaskId) return;
    try {
      const response = await githubRequest('/api/github/unlink', {
        method: 'POST',
        body: JSON.stringify({ taskId: currentTaskId, externalObjectId })
      });
      if (!response.ok) throw new Error('UNLINK_FAILED');
      await loadLinks();
      setMessage('已移除关联。');
    } catch {
      setMessage('移除失败，请稍后重试。', 'error');
    }
  }

  async function createBranch() {
    if (!currentTaskId) return;
    branchButton.disabled = true;
    setMessage('正在通过 GitHub API 创建分支…');
    try {
      const response = await githubRequest('/api/github/branch', {
        method: 'POST',
        body: JSON.stringify({ taskId: currentTaskId, repo: repo() })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setMessage(data?.error?.message || '分支创建失败。', 'error');
        return;
      }
      setMessage(`${data.existed ? '分支已存在' : '分支已创建'}：${data.branch}`, 'success');
      window.open(data.pullRequestUrl || data.url, '_blank', 'noopener,noreferrer');
    } catch {
      setMessage('网络异常，分支未创建。', 'error');
    } finally {
      branchButton.disabled = false;
    }
  }

  function updateCreateLinks() {
    const taskTitle = dialog.querySelector('#taskTitle')?.value || '';
    const ownerRepo = repo();
    if (!ownerRepo || !ownerRepo.includes('/')) {
      newIssueLink.removeAttribute('href');
      newPrLink.removeAttribute('href');
      return;
    }
    const issueUrl = new URL(`https://github.com/${ownerRepo}/issues/new`);
    issueUrl.searchParams.set('title', taskTitle);
    issueUrl.searchParams.set('body', `来自 Flowday 任务：${taskTitle}`);
    newIssueLink.href = issueUrl.toString();

    const prUrl = new URL(`https://github.com/${ownerRepo}/compare`);
    prUrl.searchParams.set('expand', '1');
    prUrl.searchParams.set('title', taskTitle);
    newPrLink.href = prUrl.toString();
  }

  searchForm.addEventListener('submit', searchGitHub);
  branchButton.addEventListener('click', createBranch);
  dialog.querySelector('#taskTitle')?.addEventListener('input', updateCreateLinks);

  const observer = new MutationObserver(() => {
    if (!dialog.open) return;
    const mode = dialog.dataset.mode;
    currentTaskId = dialog.dataset.taskId || null;
    const isEdit = mode === 'edit' && Boolean(currentTaskId);
    panel.hidden = !isEdit;

    if (isEdit) {
      updateCreateLinks();
      loadLinks();
    } else {
      linksContainer.replaceChildren();
      resultsContainer.replaceChildren();
      setMessage('');
    }
  });
  observer.observe(dialog, { attributes: true, attributeFilter: ['open', 'data-task-id', 'data-mode'] });
}
