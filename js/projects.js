/* Project picker and lightweight management dialog. Exposes window.FlowdayProjects. */
(() => {
  'use strict';

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const state = {
    projects: [],
    loaded: false,
    loading: null,
    filterValue: 'all',
    formValue: ''
  };

  function request(path, options = {}) {
    if (!window.FlowdayAuth?.request) throw new Error('UNAUTHORIZED');
    return window.FlowdayAuth.request(path, options);
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[char]));
  }

  function byId(id) {
    return state.projects.find((project) => project.id === id) || null;
  }

  async function load({ force = false, includeArchived = true } = {}) {
    if (state.loading && !force) return state.loading;
    if (state.loaded && !force) return state.projects;

    const search = includeArchived ? '?archived=1' : '';
    state.loading = (async () => {
      const response = await request(`/api/projects${search}`);
      if (!response.ok) throw new Error(`PROJECTS_LOAD_FAILED_${response.status}`);
      const data = await response.json();
      state.projects = Array.isArray(data.projects) ? data.projects : [];
      state.loaded = true;
      document.querySelectorAll('[data-project-select]').forEach((select) => {
        fillSelect(select, select.value);
      });
      window.dispatchEvent(new CustomEvent('flowday:projects-changed'));
      return state.projects;
    })();

    try {
      return await state.loading;
    } finally {
      state.loading = null;
    }
  }

  function activeProjects() {
    return state.projects.filter((project) => !project.archivedAt);
  }

  function fillSelect(select, selectedId = '') {
    if (!select) return;
    const kind = select.dataset.projectSelect || 'form';
    const current = selectedId ?? select.value;
    if (kind === 'filter') {
      select.innerHTML = `
        <option value="all">全部项目</option>
        <option value="none">未分组</option>
        ${state.projects.map((project) => `
          <option value="${escapeHtml(project.id)}">${escapeHtml(project.name)}${project.archivedAt ? '（已归档）' : ''}</option>
        `).join('')}
      `;
    } else {
      const selectedProject = byId(current);
      const formProjects = activeProjects();
      if (selectedProject?.archivedAt && !formProjects.some((project) => project.id === selectedProject.id)) {
        formProjects.push(selectedProject);
      }
      select.innerHTML = `
        <option value="">无项目</option>
        ${formProjects.map((project) => `
          <option value="${escapeHtml(project.id)}">${escapeHtml(project.name)}${project.archivedAt ? '（已归档）' : ''}</option>
        `).join('')}
      `;
    }

    if (current && (current === 'all' || current === 'none' || UUID_RE.test(current))
      && Array.from(select.options).some((option) => option.value === current)) {
      select.value = current;
    } else if (kind === 'filter') {
      select.value = 'all';
    } else {
      select.value = '';
    }
  }

  function badge(projectId, { interactive = false } = {}) {
    const project = byId(projectId);
    if (!project) return null;
    const element = document.createElement('span');
    element.className = 'project-badge';
    element.dataset.projectId = project.id;
    element.style.setProperty('--project-color', project.color || '#7aa86b');
    if (interactive) element.setAttribute('role', 'button');
    element.title = project.archivedAt ? `${project.name}（已归档）` : project.name;
    element.innerHTML = `
      <span class="project-dot" style="background:${escapeHtml(project.color)}"></span>
      <span class="project-badge-name">${escapeHtml(project.name)}</span>
    `;
    return element;
  }

  function projectName(projectId) {
    return byId(projectId)?.name || '';
  }

  async function mutate(path, options) {
    // FlowdayAuth.request sets JSON content-type automatically; setting it
    // here too can create duplicate case-different headers in production.
    const response = await request(path, options);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data?.error?.message || `请求失败（${response.status}）`);
    }
    await load({ force: true });
    return data;
  }

  function ensureManager() {
    let dialog = document.querySelector('#projectManagerDialog');
    if (dialog) return dialog;

    dialog = document.createElement('dialog');
    dialog.id = 'projectManagerDialog';
    dialog.className = 'project-manager-dialog';
    dialog.innerHTML = `
      <div class="dialog-surface project-manager-surface">
        <div class="dialog-header">
          <div>
            <p class="eyebrow">项目</p>
            <h2>管理项目</h2>
          </div>
          <button class="icon-btn" type="button" data-close aria-label="关闭项目管理">×</button>
        </div>
        <form class="project-create-form" id="projectCreateForm">
          <input id="newProjectName" maxlength="60" placeholder="新项目名称，例如：Flowday" autocomplete="off" required>
          <input id="newProjectColor" type="color" value="#7aa86b" aria-label="项目颜色">
          <button class="btn btn-primary" type="submit">新建</button>
        </form>
        <div class="project-manager-list" id="projectManagerList"></div>
        <p class="project-manager-hint">删除项目不会删除任务，任务会变为“未分组”。归档后新建任务时不再显示该项目。</p>
      </div>
    `;
    document.body.append(dialog);

    dialog.addEventListener('click', (event) => {
      if (event.target === dialog || event.target.closest('[data-close]')) dialog.close();
    });

    dialog.querySelector('#projectCreateForm').addEventListener('submit', async (event) => {
      event.preventDefault();
      const input = dialog.querySelector('#newProjectName');
      const color = dialog.querySelector('#newProjectColor').value;
      const name = input.value.trim();
      if (!name) return;
      const button = event.submitter;
      if (button) button.disabled = true;
      try {
        await mutate('/api/projects', {
          method: 'POST',
          body: JSON.stringify({ name, color })
        });
        input.value = '';
        renderManagerList();
      } catch (error) {
        window.alert(error.message);
      } finally {
        if (button) button.disabled = false;
      }
    });

    return dialog;
  }

  function renderManagerList() {
    const list = document.querySelector('#projectManagerList');
    if (!list) return;
    if (!state.projects.length) {
      list.innerHTML = '<p class="project-empty">还没有项目。先在上方创建一个。</p>';
      return;
    }

    list.replaceChildren(...state.projects.map((project) => {
      const row = document.createElement('div');
      row.className = `project-row${project.archivedAt ? ' is-archived' : ''}`;
      row.dataset.projectId = project.id;
      row.innerHTML = `
        <span class="project-dot" style="background:${escapeHtml(project.color)}"></span>
        <span class="project-row-name">${escapeHtml(project.name)}</span>
        <span class="project-row-count">${Number(project.taskCount || 0)} 任务</span>
        <span class="project-row-actions">
          <button type="button" data-action="rename">重命名</button>
          <button type="button" data-action="archive">${project.archivedAt ? '恢复' : '归档'}</button>
          <button type="button" class="danger-text" data-action="delete">删除</button>
        </span>
      `;

      row.querySelector('[data-action="rename"]').addEventListener('click', async () => {
        const name = window.prompt('项目名称', project.name);
        if (name === null) return;
        const trimmed = name.trim();
        if (!trimmed) return;
        try {
          await mutate(`/api/projects/item?id=${encodeURIComponent(project.id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ name: trimmed })
          });
          renderManagerList();
        } catch (error) {
          window.alert(error.message);
        }
      });

      row.querySelector('[data-action="archive"]').addEventListener('click', async () => {
        try {
          await mutate(`/api/projects/item?id=${encodeURIComponent(project.id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ archived: !project.archivedAt })
          });
          renderManagerList();
        } catch (error) {
          window.alert(error.message);
        }
      });

      row.querySelector('[data-action="delete"]').addEventListener('click', async () => {
        const confirmed = window.confirm(`删除项目“${project.name}”？任务不会被删除，将变为未分组。`);
        if (!confirmed) return;
        try {
          await mutate(`/api/projects/item?id=${encodeURIComponent(project.id)}`, { method: 'DELETE' });
          renderManagerList();
        } catch (error) {
          window.alert(error.message);
        }
      });

      return row;
    }));
  }

  async function openManager() {
    const dialog = ensureManager();
    if (!dialog.open) dialog.showModal();
    try {
      await load({ force: true, includeArchived: true });
      renderManagerList();
    } catch (error) {
      const list = dialog.querySelector('#projectManagerList');
      if (list) list.textContent = '项目加载失败，请确认已登录后重试。';
    }
  }

  function init() {
    const filter = document.querySelector('#projectFilter');
    const formSelect = document.querySelector('#taskProjectId');
    if (filter) {
      filter.dataset.projectSelect = 'filter';
      fillSelect(filter, state.filterValue);
      filter.addEventListener('change', () => {
        state.filterValue = filter.value;
        window.dispatchEvent(new CustomEvent('flowday:project-filter-change', {
          detail: { projectId: filter.value }
        }));
      });
    }
    if (formSelect) {
      formSelect.dataset.projectSelect = 'form';
      fillSelect(formSelect, state.formValue);
      formSelect.addEventListener('change', () => {
        state.formValue = formSelect.value;
      });
    }

    document.querySelector('#projectManageButton')?.addEventListener('click', openManager);
    window.addEventListener('flowday:projects-changed', () => {
      if (filter) fillSelect(filter, filter.value);
      if (formSelect) fillSelect(formSelect, formSelect.value);
      const managerOpen = document.querySelector('#projectManagerDialog[open]');
      if (managerOpen) renderManagerList();
    });
  }

  window.FlowdayProjects = {
    init,
    load,
    byId,
    list: () => state.projects.slice(),
    activeProjects,
    fillSelect,
    badge,
    projectName,
    openManager,
    isProjectId: (value) => typeof value === 'string' && UUID_RE.test(value)
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
