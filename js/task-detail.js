const dialog = document.querySelector('#taskDialog');
const extras = document.querySelector('#taskExtras');
const markdownInputHidden = document.querySelector('#taskMarkdownInput');
const checklistInputHidden = document.querySelector('#taskChecklistInput');

if (dialog && extras && markdownInputHidden && checklistInputHidden) {
  extras.innerHTML = `
    <div class="detail-toolbar">
      <div class="detail-tabs" role="tablist" aria-label="任务详情编辑">
        <button type="button" class="detail-tab is-active" data-detail-tab="markdown" role="tab" aria-selected="true">Markdown 笔记</button>
        <button type="button" class="detail-tab" data-detail-tab="checklist" role="tab" aria-selected="false">
          检查清单 <span class="checklist-count" id="checklistCount">0/0</span>
        </button>
      </div>
      <label class="template-select">
        <span class="visually-hidden">插入模板</span>
        <select id="templateSelect" aria-label="插入任务模板">
          <option value="">插入模板…</option>
          <option value="bug">Bug 排查</option>
          <option value="review">PR Review</option>
          <option value="deploy">部署检查</option>
        </select>
      </label>
    </div>

    <div class="detail-panel" data-detail-panel="markdown">
      <div class="markdown-toolbar">
        <button type="button" class="markdown-preview-toggle" id="markdownPreviewToggle">预览</button>
        <span>支持标题、列表、代码块和链接</span>
      </div>
      <textarea id="markdownEditor" class="markdown-editor" rows="7"
        placeholder="记录方案、排查过程、代码片段或 Review 结论…"></textarea>
      <div class="markdown-preview" id="markdownPreview" hidden></div>
    </div>

    <div class="detail-panel" data-detail-panel="checklist" hidden>
      <ul class="checklist-editor" id="checklistEditor" aria-label="检查清单项"></ul>
      <div class="checklist-add" id="checklistAddForm">
        <input id="checklistNewInput" type="text" maxlength="180" placeholder="添加检查项，例如：验证生产环境回滚路径" autocomplete="off">
        <button type="button" id="checklistAddButton">添加</button>
      </div>
    </div>
  `;

  const tabs = [...extras.querySelectorAll('[data-detail-tab]')];
  const panels = [...extras.querySelectorAll('[data-detail-panel]')];
  const markdownEditor = extras.querySelector('#markdownEditor');
  const markdownPreview = extras.querySelector('#markdownPreview');
  const previewToggle = extras.querySelector('#markdownPreviewToggle');
  const checklistEditor = extras.querySelector('#checklistEditor');
  const checklistForm = extras.querySelector('#checklistAddForm');
  const checklistAddButton = extras.querySelector('#checklistAddButton');
  const checklistNewInput = extras.querySelector('#checklistNewInput');
  const checklistCount = extras.querySelector('#checklistCount');
  const templateSelect = extras.querySelector('#templateSelect');

  let currentTaskId = null;
  let items = [];
  let previewing = false;

  const TEMPLATES = {
    bug: {
      markdown: `## 问题现象\n\n- 影响范围：\n- 首次出现时间：\n\n## 排查记录\n\n\`\`\`text\n在此粘贴日志或复现命令\n\`\`\`\n\n## 结论与验证\n\n- 根因：\n- 验证方式：`,
      checklist: ['稳定复现步骤', '补充预期与实际结果', '检查错误日志和关联 PR', '验证修复与回滚路径']
    },
    review: {
      markdown: `## Review 重点\n\n- 变更范围：\n- 风险点：\n- 测试建议：\n\n## 结论\n\n- [ ] Approve\n- [ ] 需要修改`,
      checklist: ['接口与数据校验完整', '错误和空状态已处理', '没有泄露密钥或敏感信息', '测试覆盖关键路径', '文档和迁移说明清晰']
    },
    deploy: {
      markdown: `## 发布信息\n\n- Commit：\n- Preview：\n- 生产地址：\n\n## 发布记录\n\n- 迁移：\n- 回滚方案：`,
      checklist: ['CI 和 Preview 检查通过', '数据库迁移已在预发验证', '环境变量和密钥齐全', '生产冒烟通过', '观察错误率与部署日志']
    }
  };

  function createItemId() {
    if (window.crypto?.randomUUID) return window.crypto.randomUUID();
    return `c_${Date.now()}_${Math.random().toString(16).slice(2)}`;
  }

  function normalizeItems(value) {
    if (!Array.isArray(value)) return [];
    return value.slice(0, 200).map((item, index) => {
      if (typeof item === 'string') {
        return { id: createItemId() + index, text: item.slice(0, 180), done: false };
      }
      return {
        id: String(item.id || `${createItemId()}-${index}`),
        text: String(item.text || item.title || '').slice(0, 180),
        done: Boolean(item.done || item.completed)
      };
    }).filter((item) => item.text.trim());
  }

  function syncHidden() {
    markdownInputHidden.value = markdownEditor.value;
    checklistInputHidden.value = JSON.stringify(items);
  }

  function updateCount() {
    const done = items.filter((item) => item.done).length;
    checklistCount.textContent = `${done}/${items.length}`;
  }

  function renderChecklist(focusId = null) {
    checklistEditor.replaceChildren();

    if (!items.length) {
      const empty = document.createElement('li');
      empty.className = 'checklist-empty';
      empty.textContent = '把验收步骤、发布检查或 Review 要点拆成可勾选项。';
      checklistEditor.append(empty);
    }

    items.forEach((item) => {
      const row = document.createElement('li');
      row.className = `checklist-item${item.done ? ' is-done' : ''}`;
      row.dataset.id = item.id;

      const label = document.createElement('label');
      label.className = 'checklist-check';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = item.done;
      checkbox.setAttribute('aria-label', `完成：${item.text}`);
      checkbox.addEventListener('change', () => {
        item.done = checkbox.checked;
        row.classList.toggle('is-done', item.done);
        updateCount();
        syncHidden();
      });
      const box = document.createElement('span');
      box.className = 'checklist-box';
      label.append(checkbox, box);

      const text = document.createElement('input');
      text.className = 'checklist-text';
      text.value = item.text;
      text.setAttribute('aria-label', '检查项内容');
      text.addEventListener('input', () => {
        item.text = text.value;
        syncHidden();
      });
      text.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          const index = items.findIndex((candidate) => candidate.id === item.id);
          const next = items[index + 1];
          if (next) {
            renderChecklist(next.id);
          } else {
            checklistNewInput.focus();
          }
        }
        if (event.key === 'Backspace' && !text.value && items.length > 1) {
          event.preventDefault();
          items = items.filter((candidate) => candidate.id !== item.id);
          renderChecklist();
          syncHidden();
        }
      });

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'checklist-remove';
      remove.textContent = '×';
      remove.setAttribute('aria-label', `删除检查项：${item.text}`);
      remove.addEventListener('click', () => {
        items = items.filter((candidate) => candidate.id !== item.id);
        renderChecklist();
        updateCount();
        syncHidden();
      });

      row.append(label, text, remove);
      checklistEditor.append(row);
    });

    updateCount();

    if (focusId) {
      const input = checklistEditor.querySelector(`[data-id="${CSS.escape(focusId)}"] .checklist-text`);
      input?.focus();
    }
  }

  function setActiveTab(name) {
    tabs.forEach((tab) => {
      const active = tab.dataset.detailTab === name;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', String(active));
    });
    panels.forEach((panel) => {
      panel.hidden = panel.dataset.detailPanel !== name;
    });
  }

  function escapeHtml(value) {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function renderMarkdown(source) {
    const codeBlocks = [];
    let text = escapeHtml(source || '');
    text = text.replace(/```(\w*)\n?([\s\S]*?)```/g, (_, lang, code) => {
      const index = codeBlocks.length;
      codeBlocks.push(`<pre class="md-code"><code data-lang="${lang}">${code.replace(/\n$/, '')}</code></pre>`);
      return `\n\n{{CODE_${index}}}\n\n`;
    });

    const lines = text.split('\n');
    const html = [];
    let listType = null;
    let paragraph = [];

    const flushParagraph = () => {
      if (!paragraph.length) return;
      html.push(`<p>${inlineMarkdown(paragraph.join('<br>'))}</p>`);
      paragraph = [];
    };

    const closeList = () => {
      if (!listType) return;
      html.push(`</${listType}>`);
      listType = null;
    };

    for (const rawLine of lines) {
      const line = rawLine.trim();
      const heading = line.match(/^(#{1,4})\s+(.*)$/);
      const unordered = line.match(/^[-*]\s+(.*)$/);
      const ordered = line.match(/^\d+[.)]\s+(.*)$/);

      if (heading) {
        flushParagraph();
        closeList();
        const level = Math.min(heading[1].length + 2, 6);
        html.push(`<h${level}>${inlineMarkdown(heading[2])}</h${level}>`);
      } else if (unordered || ordered) {
        flushParagraph();
        const type = unordered ? 'ul' : 'ol';
        if (listType !== type) {
          closeList();
          listType = type;
          html.push(`<${type}>`);
        }
        html.push(`<li>${inlineMarkdown((unordered || ordered)[1])}</li>`);
      } else if (!line) {
        flushParagraph();
        closeList();
      } else if (/^\{\{CODE_\d+\}\}$/.test(line)) {
        flushParagraph();
        closeList();
        const index = Number(line.match(/\d+/)[0]);
        html.push(codeBlocks[index] || '');
      } else {
        closeList();
        paragraph.push(line);
      }
    }

    flushParagraph();
    closeList();
    return html.join('');
  }

  function inlineMarkdown(text) {
    return text
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  }

  function setPreview(enabled) {
    previewing = enabled;
    markdownEditor.hidden = enabled;
    markdownPreview.hidden = !enabled;
    previewToggle.textContent = enabled ? '编辑' : '预览';
    previewToggle.classList.toggle('is-active', enabled);
    if (enabled) {
      markdownPreview.innerHTML = renderMarkdown(markdownEditor.value);
    }
  }

  previewToggle.addEventListener('click', () => setPreview(!previewing));
  markdownEditor.addEventListener('input', syncHidden);

  const addChecklistItem = () => {
    const text = checklistNewInput.value.trim();
    if (!text) return;
    items.push({ id: createItemId(), text, done: false });
    checklistNewInput.value = '';
    renderChecklist(items[items.length - 1].id);
    updateCount();
    syncHidden();
    checklistNewInput.focus();
  };

  checklistAddButton.addEventListener('click', addChecklistItem);
  checklistNewInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      addChecklistItem();
    }
  });

  templateSelect.addEventListener('change', () => {
    const template = TEMPLATES[templateSelect.value];
    templateSelect.value = '';
    if (!template) return;

    const currentMarkdown = markdownEditor.value.trim();
    markdownEditor.value = currentMarkdown
      ? `${currentMarkdown}\n\n---\n\n${template.markdown}`
      : template.markdown;

    const existing = new Set(items.map((item) => item.text));
    template.checklist.forEach((text) => {
      if (!existing.has(text)) items.push({ id: createItemId(), text, done: false });
    });

    renderChecklist();
    updateCount();
    syncHidden();
    setActiveTab('markdown');
  });

  let detailLoadSeq = 0;

  function setDetailControlsLoading(loading) {
    markdownEditor.disabled = loading;
    checklistNewInput.disabled = loading;
    checklistAddButton.disabled = loading;
    checklistEditor.setAttribute('aria-busy', loading ? 'true' : 'false');
  }

  async function loadDialogState() {
    if (!dialog.open) return;

    const loadSeq = ++detailLoadSeq;
    const mode = dialog.dataset.mode;
    currentTaskId = dialog.dataset.taskId || null;
    setPreview(false);

    if (mode === 'edit' && currentTaskId) {
      const task = window.FlowdayBoardActions?.getTasks?.().find((item) => item.id === currentTaskId);
      const needsRemoteDetail = task?.detailsLoaded !== true;
      markdownEditor.value = task?.markdown || '';
      items = normalizeItems(task?.checklist);
      setDetailControlsLoading(needsRemoteDetail);
      renderChecklist();
      syncHidden();
      setActiveTab('markdown');

      try {
        const detailed = await window.FlowdayBoardActions?.ensureTaskDetail?.(currentTaskId);
        if (
          loadSeq !== detailLoadSeq
          || !dialog.open
          || dialog.dataset.mode !== 'edit'
          || dialog.dataset.taskId !== currentTaskId
        ) {
          return;
        }
        if (detailed) {
          markdownEditor.value = detailed.markdown || '';
          items = normalizeItems(detailed.checklist);
          renderChecklist();
          syncHidden();
          if (previewToggle.getAttribute('aria-pressed') === 'true') {
            markdownPreview.innerHTML = renderMarkdown(markdownEditor.value);
          }
        }
      } catch {
        // Keep locally cached values; the save path omits unloaded large fields.
      } finally {
        if (loadSeq === detailLoadSeq) setDetailControlsLoading(false);
      }
    } else {
      markdownEditor.value = '';
      items = [];
      setDetailControlsLoading(false);
      renderChecklist();
      syncHidden();
      setActiveTab('markdown');
    }
  }

  tabs.forEach((tab) => tab.addEventListener('click', () => setActiveTab(tab.dataset.detailTab)));

  new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.attributeName === 'open' && dialog.open) {
        loadDialogState();
        return;
      }
      if ((mutation.attributeName === 'data-task-id' || mutation.attributeName === 'data-mode') && dialog.open) {
        loadDialogState();
      }
    }
  }).observe(dialog, { attributes: true, attributeFilter: ['open', 'data-task-id', 'data-mode'] });

  window.FlowdayTaskDetail = {
    getMarkdown: () => markdownEditor.value,
    getChecklist: () => items,
    renderMarkdown
  };
}
