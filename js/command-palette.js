import { parseQuickInput } from './parse-quick-input.js';

const ready = () => new Promise((resolve) => {
  if (window.FlowdayBoardActions) resolve(window.FlowdayBoardActions);
  else window.addEventListener('flowday:board-ready', () => resolve(window.FlowdayBoardActions), { once: true });
});

function el(tag, className, html) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (html !== undefined) node.innerHTML = html;
  return node;
}

function normalizeText(value) {
  return String(value || '').toLowerCase().replace(/\s+/g, '');
}

function highlight(text, query) {
  const safe = String(text);
  const q = query.trim();
  if (!q) return safe;
  const index = safe.toLowerCase().indexOf(q.toLowerCase());
  if (index === -1) return safe;
  return `${safe.slice(0, index)}<mark>${safe.slice(index, index + q.length)}</mark>${safe.slice(index + q.length)}`;
}

const palette = el('dialog', 'command-dialog');
palette.setAttribute('aria-labelledby', 'commandPaletteTitle');
palette.innerHTML = `
  <form class="command-panel" id="commandForm">
    <div class="command-input-row">
      <svg class="icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <circle cx="9" cy="9" r="5.5" stroke="currentColor" stroke-width="1.5"/>
        <path d="m13.2 13.2 3.1 3.1" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
      </svg>
      <input id="commandInput" type="text" autocomplete="off" spellcheck="false"
        placeholder="输入任务或命令：#标签 !高 due:明天 @仓库 pr:123"
        aria-label="命令面板与快速创建">
      <kbd>ESC</kbd>
    </div>
    <div class="command-preview" id="commandPreview" hidden></div>
    <div class="command-list" id="commandList" role="listbox" aria-label="可用操作"></div>
    <div class="command-footer">
      <span><kbd>↑</kbd><kbd>↓</kbd> 选择</span>
      <span><kbd>↵</kbd> 执行</span>
      <span><kbd>⌘/Ctrl K</kbd> 开关</span>
    </div>
  </form>
`;
document.body.append(palette);

const form = palette.querySelector('#commandForm');
const input = palette.querySelector('#commandInput');
const list = palette.querySelector('#commandList');
const preview = palette.querySelector('#commandPreview');

let actions = null;
let activeIndex = 0;
let currentItems = [];

function closePalette() {
  if (palette.open) palette.close();
}

function openPalette(prefill = '') {
  if (document.querySelector('#taskDialog[open], #archiveDialog[open], #syncDialog[open]')) return;
  if (!palette.open) palette.showModal();
  input.value = prefill;
  render();
  requestAnimationFrame(() => {
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  });
}

function taskCommandItems(parsed) {
  if (!parsed.title) return [];
  const statusLabel = { todo: '待办', doing: '进行中', done: '已完成' }[parsed.status];
  return [{
    id: 'create-parsed',
    group: '快速创建',
    title: `创建任务：${parsed.title}`,
    hint: [
      parsed.priority === 'high' ? '高优先级' : parsed.priority === 'low' ? '低优先级' : '',
      ...parsed.tags.map((tag) => `#${tag}`),
      parsed.dueDate || '',
      statusLabel,
      parsed.repo ? `@${parsed.repo}` : '',
      parsed.prNumber ? `PR #${parsed.prNumber}` : ''
    ].filter(Boolean).join(' · ') || '保存到看板',
    keywords: parsed.raw,
    icon: 'plus',
    run() {
      actions.createTask({
        title: parsed.title,
        tags: parsed.tags,
        priority: parsed.priority,
        dueDate: parsed.dueDate,
        status: parsed.status,
        source: {
          repo: parsed.repo,
          prNumber: parsed.prNumber,
          issueNumber: parsed.issueNumber,
          quickInput: parsed.raw
        }
      });
    }
  }];
}

function staticCommands(query) {
  const tasks = actions.getTasks?.() || [];
  const latest = tasks
    .filter((task) => !task.archived)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];

  const commands = [
    { id: 'new-todo', group: '新建', title: '新建待办任务', keywords: 'new create task 新建 任务 待办', run: () => actions.openCreate('todo') },
    { id: 'new-doing', group: '新建', title: '新建进行中任务', keywords: 'doing progress 进行中', run: () => actions.openCreate('doing') },
    { id: 'new-done', group: '新建', title: '新建已完成任务', keywords: 'done completed 已完成', run: () => actions.openCreate('done') },
    { id: 'search', group: '查找', title: `搜索“${query || '任务'}”`, keywords: 'search find 搜索 查找', run: () => actions.focusSearch(query) },
    { id: 'filter-all', group: '视图', title: '查看全部任务', keywords: 'all view 全部 视图', priority: 5, run: () => actions.setQuickFilter('all') },
    { id: 'filter-due', group: '视图', title: '查看到期任务', keywords: 'due today 到期 今天', priority: 8, run: () => actions.setQuickFilter('due') },
    { id: 'filter-high', group: '视图', title: '查看高优先级任务', keywords: 'high priority 高优先级', priority: 8, run: () => actions.setQuickFilter('high') },
    { id: 'sort-manual', group: '排序', title: '按手动顺序排序', keywords: 'sort manual order 排序 手动', run: () => actions.setSortMode('manual') },
    { id: 'sort-priority', group: '排序', title: '按优先级排序', keywords: 'sort priority 优先级', run: () => actions.setSortMode('priority') },
    { id: 'sort-due', group: '排序', title: '按截止日期排序', keywords: 'sort due date 截止', run: () => actions.setSortMode('due') },
    { id: 'sort-created', group: '排序', title: '按最新创建排序', keywords: 'sort created newest 创建', run: () => actions.setSortMode('newest') },
    { id: 'archive-done', group: '数据', title: '归档全部已完成', keywords: 'archive done completed 归档 完成', run: () => actions.runDataAction('archive-done') },
    { id: 'open-archive', group: '数据', title: '打开归档箱', keywords: 'archive restore 归档箱 恢复', run: () => actions.runDataAction('open-archive') },
    { id: 'export-json', group: '数据', title: '导出 JSON 备份', keywords: 'export json backup 导出 备份', run: () => actions.runDataAction('export-json') },
    { id: 'export-csv', group: '数据', title: '导出 CSV', keywords: 'export csv excel 导出', run: () => actions.runDataAction('export-csv') },
    { id: 'capture-token', group: '集成', title: '管理快速捕获 Token 与书签', keywords: 'api token bookmarklet capture 书签 捕获', run: () => openTokenDialog() }
  ];

  if (latest) {
    for (const status of ['todo', 'doing', 'done']) {
      const label = { todo: '待办', doing: '进行中', done: '已完成' }[status];
      commands.push({
        id: `move-latest-${status}`,
        group: '状态',
        title: `将最近任务移到${label}`,
        hint: latest.title.slice(0, 48),
        keywords: `status move ${status} 状态 移动 ${label}`,
        run: () => actions.moveTask(latest.id, status)
      });
    }
  }

  return commands;
}

function taskResultItems(query) {
  if (!query || query.startsWith('>')) return [];
  const q = normalizeText(query);
  if (q.length < 1) return [];

  return (actions.getTasks?.() || [])
    .filter((task) => !task.archived)
    .filter((task) => normalizeText(`${task.title} ${task.note} ${task.tags.join(' ')}`).includes(q))
    .slice(0, 5)
    .map((task) => ({
      id: `task-${task.id}`,
      group: '任务',
      title: task.title,
      hint: `${{ todo: '待办', doing: '进行中', done: '已完成' }[task.status]} · ${task.priority}`,
      keywords: task.title,
      run() {
        actions.openEdit(task.id);
      }
    }));
}

function scoreItem(item, query) {
  if (!query) return 1;
  const haystack = normalizeText(`${item.title} ${item.keywords || ''} ${item.hint || ''}`);
  const q = normalizeText(query.replace(/^>/, ''));
  if (!q) return 1;
  if (haystack.startsWith(q)) return 0;
  return haystack.includes(q) ? 1 : -1;
}

function renderPreview(parsed) {
  if (!parsed.tokens.length) {
    preview.hidden = true;
    preview.replaceChildren();
    return;
  }
  preview.hidden = false;
  preview.replaceChildren(...parsed.tokens.map((token) => {
    const chip = el('span', `command-chip command-chip-${token.type}`, token.label);
    return chip;
  }));
}

function render() {
  const raw = input.value;
  const parsed = parseQuickInput(raw);
  renderPreview(parsed);

  const query = raw.trim();
  const createItems = query ? taskCommandItems(parsed) : [];
  const searchItems = taskResultItems(parsed.title || query);
  const commandQuery = query.startsWith('>') ? query.slice(1).trim() : query;
  const commandItems = staticCommands(commandQuery)
    .map((item) => ({ ...item, score: scoreItem(item, commandQuery) }))
    .filter((item) => item.score >= 0)
    .sort((a, b) =>
      a.score - b.score ||
      (b.priority || 0) - (a.priority || 0) ||
      a.title.localeCompare(b.title, 'zh-CN')
    )
    .slice(0, query ? 9 : 8);

  currentItems = [...createItems, ...searchItems, ...commandItems];
  activeIndex = Math.min(activeIndex, Math.max(0, currentItems.length - 1));
  list.replaceChildren();

  if (!currentItems.length) {
    list.append(el('div', 'command-empty', '没有匹配操作。按 Enter 仍可创建任务。'));
    return;
  }

  let lastGroup = '';
  currentItems.forEach((item, index) => {
    if (item.group !== lastGroup) {
      lastGroup = item.group;
      list.append(el('p', 'command-group-label', lastGroup));
    }

    const option = el('button', `command-item ${index === activeIndex ? 'is-active' : ''}`);
    option.type = 'button';
    option.id = `command-option-${index}`;
    option.setAttribute('role', 'option');
    option.setAttribute('aria-selected', index === activeIndex ? 'true' : 'false');
    option.innerHTML = `
      <span class="command-item-title">${highlight(item.title, parsed.title || query)}</span>
      ${item.hint ? `<span class="command-item-hint">${item.hint}</span>` : ''}
    `;
    option.addEventListener('click', () => execute(index));
    option.addEventListener('mousemove', () => {
      activeIndex = index;
      updateActiveStyles();
    });
    list.append(option);
  });
}

function updateActiveStyles() {
  list.querySelectorAll('.command-item').forEach((node, index) => {
    const active = index === activeIndex;
    node.classList.toggle('is-active', active);
    node.setAttribute('aria-selected', active ? 'true' : 'false');
    if (active) node.scrollIntoView({ block: 'nearest' });
  });
}

function execute(index = activeIndex) {
  const item = currentItems[index];
  if (!item) return;
  closePalette();
  setTimeout(() => item.run(), 40);
}

input.addEventListener('input', () => {
  activeIndex = 0;
  render();
});

input.addEventListener('keydown', (event) => {
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    activeIndex = Math.min(currentItems.length - 1, activeIndex + 1);
    updateActiveStyles();
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    activeIndex = Math.max(0, activeIndex - 1);
    updateActiveStyles();
  } else if (event.key === 'Enter') {
    event.preventDefault();
    if (currentItems[activeIndex]) execute();
    else {
      const parsed = parseQuickInput(input.value);
      if (parsed.title) {
        closePalette();
        actions.createTask({
          title: parsed.title,
          tags: parsed.tags,
          priority: parsed.priority,
          dueDate: parsed.dueDate,
          status: parsed.status
        });
      }
    }
  }
});

palette.addEventListener('click', (event) => {
  if (event.target === palette) closePalette();
});

palette.addEventListener('close', () => {
  if (!document.querySelector('.task-dialog[open], .archive-dialog[open]')) {
    document.querySelector('#searchInput')?.focus?.();
  }
});

document.addEventListener('keydown', async (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    actions = await ready();
    if (palette.open) closePalette();
    else openPalette();
  }
});

async function openTokenDialog() {
  const dialog = el('dialog', 'task-dialog token-dialog');
  dialog.innerHTML = `
    <div class="dialog-panel">
      <div class="dialog-top"><p class="dialog-eyebrow">Capture API</p></div>
      <h2 class="dialog-title">快速捕获 Token 与书签</h2>
      <p class="token-copy">Token 只在创建时完整显示一次。书签会把当前网页标题、链接和选中文本带到 Flowday。</p>
      <div class="token-create-row">
        <input id="tokenName" placeholder="Token 名称，例如 Chrome 书签" value="浏览器书签">
        <button class="btn btn-primary" id="createTokenButton" type="button">生成 Token</button>
      </div>
      <div class="token-once" id="tokenOnce" hidden>
        <label for="tokenValue">新 Token</label>
        <textarea id="tokenValue" readonly rows="3"></textarea>
        <button class="btn btn-quiet" id="copyTokenButton" type="button">复制 Token</button>
      </div>
      <div class="token-list" id="tokenList">正在读取…</div>
      <div class="bookmarklet-row">
        <label>捕获书签链接（拖到书签栏）</label>
        <a class="bookmarklet-link btn btn-quiet" id="bookmarkletLink" href="#">Flowday 捕获</a>
        <p class="token-copy">也可向 <code>/api/capture</code> 发送 <code>Authorization: Bearer fdt_...</code>。</p>
      </div>
      <div class="dialog-actions">
        <button class="btn btn-primary" id="closeTokenButton" type="button">完成</button>
      </div>
    </div>
  `;
  document.body.append(dialog);
  dialog.showModal();

  const link = dialog.querySelector('#bookmarkletLink');
  const bookmarklet = `javascript:(()=>{const s=window.getSelection?window.getSelection().toString():'';window.open(${JSON.stringify(window.location.origin + '/?capture=')}+encodeURIComponent(document.title+'\\n'+location.href+(s?'\\n'+s:'')),'flowday-capture','width=720,height=640');})();`;
  link.href = bookmarklet;
  link.addEventListener('click', (event) => event.preventDefault());

  async function loadTokens() {
    const response = await window.FlowdayAuth.request('/api/tokens');
    const data = await response.json();
    const listNode = dialog.querySelector('#tokenList');
    listNode.replaceChildren();
    const active = (data.tokens || []).filter((token) => !token.revoked_at);
    if (!active.length) {
      listNode.append(el('p', 'token-empty', '还没有有效 Token。'));
      return;
    }
    active.forEach((token) => {
      const row = el('div', 'token-row');
      row.innerHTML = `<span><strong>${token.name}</strong><code>${token.prefix}…</code></span><button class="btn btn-quiet token-revoke" data-id="${token.id}">吊销</button>`;
      row.querySelector('.token-revoke').addEventListener('click', async () => {
        await window.FlowdayAuth.request(`/api/tokens/${token.id}`, { method: 'DELETE' });
        loadTokens();
      });
      listNode.append(row);
    });
  }

  dialog.querySelector('#createTokenButton').addEventListener('click', async () => {
    const name = dialog.querySelector('#tokenName').value || '快速捕获';
    const response = await window.FlowdayAuth.request('/api/tokens', {
      method: 'POST',
      body: JSON.stringify({ name })
    });
    const data = await response.json();
    if (!response.ok) return;
    const once = dialog.querySelector('#tokenOnce');
    once.hidden = false;
    dialog.querySelector('#tokenValue').value = data.token;
    loadTokens();
  });

  dialog.querySelector('#copyTokenButton').addEventListener('click', async () => {
    await navigator.clipboard.writeText(dialog.querySelector('#tokenValue').value);
    dialog.querySelector('#copyTokenButton').textContent = '已复制';
  });

  dialog.querySelector('#closeTokenButton').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  loadTokens();
}

window.addEventListener('flowday:open-tokens', () => {
  ready().then(openTokenDialog);
});

const params = new URLSearchParams(window.location.search);
const captureText = params.get('capture');
if (captureText) {
  ready().then(() => {
    window.setTimeout(() => openPalette(captureText), 500);
    const url = new URL(window.location.href);
    url.searchParams.delete('capture');
    window.history.replaceState({}, '', url);
  });
}
