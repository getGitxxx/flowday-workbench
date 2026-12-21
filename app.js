(() => {
  'use strict';

  const STORAGE_KEY = 'flowday.workbench.v1';
  const PREFS_KEY = 'flowday.workbench.prefs.v1';
  const DELETES_KEY = 'flowday.workbench.deletes.v1';
  const SYNC_STATE_KEY = 'flowday.workbench.sync.v1';
  const STATUSES = ['todo', 'doing', 'done'];
  const STATUS_LABELS = {
    todo: '待办',
    doing: '进行中',
    done: '已完成'
  };
  const PRIORITY_LABELS = {
    high: '高优先级',
    normal: '中优先级',
    low: '低优先级'
  };
  const PRIORITY_WEIGHT = { high: 0, normal: 1, low: 2 };
  const SEGMENT_COUNT = 24;
  const TOAST_MS = 5600;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const board = document.querySelector('#board');
  const summaryText = document.querySelector('#summaryText');
  const fractionText = document.querySelector('#fractionText');
  const percentNumber = document.querySelector('#percentNumber');
  const segmentsElement = document.querySelector('#segments');
  const progressBar = segmentsElement;
  const legend = {
    todo: document.querySelector('#legendTodo'),
    doing: document.querySelector('#legendDoing'),
    done: document.querySelector('#legendDone')
  };
  const storageNote = document.querySelector('#storageNote');
  const pendingSyncNote = document.querySelector('#pendingSyncNote');
  const dateElement = document.querySelector('#todayDate');

  const columnElements = {};
  const listElements = {};
  const countElements = {};
  const emptyElements = {};
  const defaultEmptyHTML = {};

  STATUSES.forEach((status) => {
    columnElements[status] = document.querySelector(`.column[data-status="${status}"]`);
    listElements[status] = document.querySelector(`#list-${status}`);
    countElements[status] = document.querySelector(`#count-${status}`);
    emptyElements[status] = document.querySelector(`#empty-${status}`);
    defaultEmptyHTML[status] = emptyElements[status].innerHTML;
  });

  const searchInput = document.querySelector('#searchInput');
  const clearSearchButton = document.querySelector('#clearSearchButton');
  const filterButtons = Array.from(document.querySelectorAll('.filter-chip'));
  const sortSelect = document.querySelector('#sortSelect');
  const filterCounts = {
    all: document.querySelector('#filterCountAll'),
    due: document.querySelector('#filterCountDue'),
    high: document.querySelector('#filterCountHigh')
  };

  const dataMenuButton = document.querySelector('#dataMenuButton');
  const dataMenu = document.querySelector('#dataMenu');

  const savedViewsBar = document.querySelector('#savedViewsBar');
  const savedViewsEmpty = document.querySelector('#savedViewsEmpty');
  const saveViewButton = document.querySelector('#saveViewButton');
  const bulkModeButton = document.querySelector('#bulkModeButton');
  const bulkBar = document.querySelector('#bulkBar');
  const bulkSelectedCount = document.querySelector('#bulkSelectedCount');
  const bulkPriority = document.querySelector('#bulkPriority');
  const bulkDueDate = document.querySelector('#bulkDueDate');
  const bulkTags = document.querySelector('#bulkTags');
  const bulkUndoButton = document.querySelector('#bulkUndoButton');
  const keyboardHelpButton = document.querySelector('#keyboardHelpButton');
  const keyboardHelpDialog = document.querySelector('#keyboardHelpDialog');
  const closeShortcutsButton = document.querySelector('#closeShortcutsButton');

  const dialog = document.querySelector('#taskDialog');
  const taskForm = document.querySelector('#taskForm');
  const titleInput = document.querySelector('#taskTitle');
  const noteInput = document.querySelector('#taskNote');
  const tagsInput = document.querySelector('#taskTags');
  const dueDateInput = document.querySelector('#taskDueDate');
  const priorityInput = document.querySelector('#taskPriority');
  const projectInput = document.querySelector('#taskProjectId');
  const projectFilterInput = document.querySelector('#projectFilter');
  const titleError = document.querySelector('#titleError');
  const dialogEyebrow = document.querySelector('#dialogEyebrow');
  const dialogTitle = document.querySelector('#dialogTitle');
  const saveTaskButton = document.querySelector('#saveTaskButton');
  const closeDialogButton = document.querySelector('#closeDialogButton');
  const cancelDialogButton = document.querySelector('#cancelDialogButton');

  const archiveDialog = document.querySelector('#archiveDialog');
  const archiveList = document.querySelector('#archiveList');
  const archiveSummary = document.querySelector('#archiveSummary');
  const closeArchiveButton = document.querySelector('#closeArchiveButton');
  const doneArchiveButton = document.querySelector('#doneArchiveButton');
  const restoreAllArchiveButton = document.querySelector('#restoreAllArchiveButton');

  const toast = document.querySelector('#toast');
  const toastMessage = document.querySelector('#toastMessage');
  const toastActionButton = document.querySelector('#undoDeleteButton');

  const ICONS = {
    edit: `
      <svg class="icon icon-sm" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M13.1 4.2l2.7 2.7M4.9 15.1l.8-3.4 7.1-7.1a1.7 1.7 0 0 1 2.4 2.4l-7.1 7.1-3.2 1z"
          stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>`,
    trash: `
      <svg class="icon icon-sm" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M3.8 5.6h12.4M8.1 5.6V4.4h3.8v1.2M5.3 5.6l.7 10h8l.7-10M8.2 8.4v4.3M11.8 8.4v4.3"
          stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>`,
    grip: `
      <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
        <circle cx="7.2" cy="4.6" r="1.25"/>
        <circle cx="12.8" cy="4.6" r="1.25"/>
        <circle cx="7.2" cy="10" r="1.25"/>
        <circle cx="12.8" cy="10" r="1.25"/>
        <circle cx="7.2" cy="15.4" r="1.25"/>
        <circle cx="12.8" cy="15.4" r="1.25"/>
      </svg>`,
    calendar: `
      <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <rect x="2.8" y="3.6" width="10.4" height="9.8" rx="2.2" stroke="currentColor" stroke-width="1.3"/>
        <path d="M5.2 2.4v2.5M10.8 2.4v2.5M2.8 6.6h10.4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
      </svg>`,
    flag: `
      <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M4 13.2V2.8M4 3h7.8l-1.7 2.5L11.8 8H4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>`,
    restore: `
      <svg class="icon icon-sm" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M4.2 8.2V4.6h3.6M4.5 5.1A6.2 6.2 0 1 1 3.8 11"
          stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>`
  };

  let tasks = [];
  let serverClockOffsetMs = 0;

  function updateServerClock(serverTime) {
    const serverMs = Date.parse(serverTime);
    if (Number.isFinite(serverMs)) serverClockOffsetMs = serverMs - Date.now();
  }

  function clockNow() {
    return Date.now() + serverClockOffsetMs;
  }

  let displayedPercent = 0;
  let percentFrame = 0;
  let pendingHighlightId = null;
  const modalCloseTimers = new WeakMap();

  let toastTimer = 0;
  let toastHideTimer = 0;
  let toastActionHandler = null;

  let dragState = null;

  const filters = {
    query: '',
    quick: 'all',
    projectId: 'all'
  };

  let prefs = loadPrefs();
  let bulkMode = false;
  const selectedTaskIds = new Set();
  const bulkHistory = [];
  let savedViews = [];

  /* ----------------------------- 基础工具 ----------------------------- */

  function uid() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    return `task-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 9)}`;
  }

  function pad(value) {
    return String(value).padStart(2, '0');
  }

  function createElement(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function cloneTasks(list) {
    return JSON.parse(JSON.stringify(list));
  }

  function findTask(id) {
    return tasks.find((task) => task.id === id) || null;
  }

  function findCardElement(id) {
    return board.querySelector(`.task-card[data-id="${CSS.escape(id)}"]`);
  }

  function startOfDay(date) {
    const copy = new Date(date);
    copy.setHours(0, 0, 0, 0);
    return copy;
  }

  function toDateValue(date) {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  function parseDateValue(value) {
    if (typeof value !== 'string') return null;
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!match) return null;

    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const date = new Date(year, month - 1, day);

    if (
      date.getFullYear() !== year ||
      date.getMonth() !== month - 1 ||
      date.getDate() !== day
    ) {
      return null;
    }

    return date;
  }

  function dateOffsetValue(days) {
    const date = startOfDay(new Date());
    date.setDate(date.getDate() + days);
    return toDateValue(date);
  }

  function formatDueShort(value) {
    const date = parseDateValue(value);
    if (!date) return '';
    return `${date.getMonth() + 1}月${date.getDate()}日`;
  }

  function formatTimestamp(timestamp) {
    if (!Number.isFinite(Number(timestamp))) return '未知时间';
    const date = new Date(Number(timestamp));
    return `${date.getMonth() + 1}月${date.getDate()}日 ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function getDueInfo(task) {
    const date = parseDateValue(task.dueDate);
    if (!date) return null;

    const today = startOfDay(new Date());
    const dueDay = startOfDay(date);
    const diffDays = Math.round((dueDay - today) / 86400000);
    const shortDate = formatDueShort(task.dueDate);

    let label;
    if (diffDays === 0) label = '今天截止';
    else if (diffDays === 1) label = '明天截止';
    else if (diffDays === -1) label = '昨天截止';
    else if (diffDays < 0) label = `${shortDate} · 逾期`;
    else label = `${shortDate} 截止`;

    let tone = 'future';
    if (task.status === 'done') tone = 'done';
    else if (diffDays < 0) tone = 'overdue';
    else if (diffDays === 0) tone = 'today';

    return { label, tone, diffDays };
  }

  function isDueOrOverdue(task) {
    if (task.archived || task.status === 'done') return false;
    const info = getDueInfo(task);
    return Boolean(info && info.diffDays <= 0);
  }

  /* ----------------------------- 偏好与存储 ----------------------------- */

  function loadPrefs() {
    const fallback = { sortMode: 'manual', lastDueReminderDate: null };
    try {
      const raw = window.localStorage.getItem(PREFS_KEY);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return {
        sortMode: ['manual', 'priority', 'due', 'created'].includes(parsed.sortMode)
          ? parsed.sortMode
          : 'manual',
        lastDueReminderDate:
          typeof parsed.lastDueReminderDate === 'string'
            ? parsed.lastDueReminderDate
            : null
      };
    } catch (error) {
      return fallback;
    }
  }

  function savePrefs() {
    if (!storageAvailable) return;
    try {
      window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch (error) {
      // 偏好设置不是关键数据，失败时静默降级为内存状态。
    }
  }

  function storageIsAccessible() {
    try {
      const testKey = '__flowday_storage_test__';
      window.localStorage.setItem(testKey, '1');
      window.localStorage.removeItem(testKey);
      return true;
    } catch (error) {
      return false;
    }
  }

  let storageAvailable = storageIsAccessible();
  let cloudReady = false;
  let syncTimer = 0;
  let syncInFlight = false;
  let syncQueuedAgain = false;
  let remoteApplying = false;
  let pendingRemoteTasks = null;
  const syncBaseline = new Map();
  let deleteQueue = loadDeleteQueue();

  function readJsonStorage(key, fallback) {
    try {
      const raw = window.localStorage.getItem(key);
      if (!raw) return fallback;
      return JSON.parse(raw);
    } catch {
      return fallback;
    }
  }

  function writeJsonStorage(key, value) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  }

  function loadDeleteQueue() {
    const data = readJsonStorage(DELETES_KEY, {});
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  }

  function saveDeleteQueue() {
    writeJsonStorage(DELETES_KEY, deleteQueue);
  }

  function markTaskDeleted(id) {
    if (!id) return;
    deleteQueue[id] = Date.now();
    saveDeleteQueue();
  }

  function unmarkTaskDeleted(id) {
    if (!id || !deleteQueue[id]) return;
    delete deleteQueue[id];
    saveDeleteQueue();
  }

  function loadSyncState() {
    return readJsonStorage(SYNC_STATE_KEY, {});
  }

  function saveSyncState(patch) {
    const current = loadSyncState();
    return writeJsonStorage(SYNC_STATE_KEY, { ...current, ...patch });
  }

  function taskSignature(task) {
    return JSON.stringify([
      task.title,
      task.note,
      task.status,
      task.priority,
      task.tags,
      task.dueDate,
      task.projectId || null,
      task.archived,
      task.archivedAt,
      task.completedAt,
      task.sortIndex,
      task.markdown || '',
      task.checklist || []
    ]);
  }

  function rebuildSyncBaseline() {
    syncBaseline.clear();
    tasks.forEach((task) => syncBaseline.set(task.id, taskSignature(task)));
  }

  function prepareTasksForPersist() {
    const manualOrder = prefs.sortMode === 'manual';

    tasks.forEach((task, index) => {
      if (!Number.isFinite(Number(task.sortIndex))) {
        task.sortIndex = Number(task.createdAt) || index;
      }
      if (manualOrder) task.sortIndex = index;

      if (!Number.isFinite(Number(task.updatedAt))) {
        task.updatedAt = Number(task.createdAt) || Date.now();
      }

      const signature = taskSignature(task);
      const previous = syncBaseline.get(task.id);
      if (previous !== undefined && previous !== signature && !remoteApplying) {
        task.updatedAt = clockNow();
      }
      syncBaseline.set(task.id, signature);
    });
  }

  function writeTasksToLocalStorage() {
    if (!storageAvailable) return false;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 2, tasks }));
      return true;
    } catch {
      storageAvailable = false;
      showStorageWarning();
      return false;
    }
  }

  function persistTasks(options = {}) {
    if (!options.remote) prepareTasksForPersist();
    const saved = writeTasksToLocalStorage();

    if (!saved) {
      showStorageWarning();
      return false;
    }

    if (cloudReady && !options.skipSync && !remoteApplying) {
      scheduleCloudSync();
    }
    return true;
  }

  function showStorageWarning() {
    if (!cloudReady) {
      storageNote.textContent = '浏览器未允许本地存储；当前改动只保留在本次页面中。';
    }
  }

  function setSyncNote(message, state = 'idle') {
    storageNote.textContent = message;
    storageNote.dataset.syncState = state;
    updatePendingSyncNote();
  }

  /* ----------------------------- 示例、读取与标准化 ----------------------------- */

  function seedTasks() {
    const now = Date.now();
    const minute = 60 * 1000;

    return [
      {
        id: uid(),
        title: '审阅新版工作台的视觉方向',
        note: '记录需要保留的留白、字体与荧光黄绿使用位置。',
        status: 'todo',
        priority: 'high',
        tags: ['设计', '复盘'],
        dueDate: dateOffsetValue(0),
        createdAt: now - 52 * minute,
        completedAt: null,
        archived: false
      },
      {
        id: uid(),
        title: '整理用户访谈中的高频反馈',
        note: '提炼三条最值得在本周验证的任务流。',
        status: 'todo',
        priority: 'normal',
        tags: ['调研'],
        dueDate: dateOffsetValue(2),
        createdAt: now - 44 * minute,
        completedAt: null,
        archived: false
      },
      {
        id: uid(),
        title: '完成个人工作台的拖拽交互',
        note: '让卡片在三列之间顺滑移动，并自动保存顺序。',
        status: 'doing',
        priority: 'high',
        tags: ['交互', '前端'],
        dueDate: dateOffsetValue(0),
        createdAt: now - 36 * minute,
        completedAt: null,
        archived: false
      },
      {
        id: uid(),
        title: '同步晨会中的项目进度',
        note: '已把关键节点更新到团队看板。',
        status: 'done',
        priority: 'normal',
        tags: ['团队'],
        dueDate: dateOffsetValue(0),
        createdAt: now - 28 * minute,
        completedAt: now - 26 * minute,
        archived: false
      },
      {
        id: uid(),
        title: '回复设计评审意见',
        note: '确认圆角、边框和动效时长。',
        status: 'done',
        priority: 'low',
        tags: ['设计'],
        dueDate: dateOffsetValue(-1),
        createdAt: now - 20 * minute,
        completedAt: now - 17 * minute,
        archived: false
      },
      {
        id: uid(),
        title: '准备明天的演示提纲',
        note: '三页讲清楚目标、进展与下一步。',
        status: 'done',
        priority: 'normal',
        tags: ['演示'],
        dueDate: dateOffsetValue(1),
        createdAt: now - 12 * minute,
        completedAt: now - 8 * minute,
        archived: false
      }
    ];
  }

  function normalizeTags(rawTags) {
    let values = [];

    if (Array.isArray(rawTags)) {
      values = rawTags;
    } else if (typeof rawTags === 'string') {
      values = rawTags.split(/[,，;；]/);
    }

    const result = [];
    for (const value of values) {
      const tag = String(value || '')
        .trim()
        .replace(/^#+/, '')
        .replace(/\s+/g, ' ')
        .slice(0, 12);

      if (tag && !result.some((existing) => existing.toLowerCase() === tag.toLowerCase())) {
        result.push(tag);
      }
      if (result.length >= 4) break;
    }

    return result;
  }

  function normalizeTask(raw) {
    if (!raw || typeof raw !== 'object') return null;

    const title = typeof raw.title === 'string' ? raw.title.trim() : '';
    if (!title) return null;

    const status = STATUSES.includes(raw.status) ? raw.status : 'todo';
    const note = typeof raw.note === 'string' ? raw.note.trim().slice(0, 220) : '';
    const createdAt = Number.isFinite(Number(raw.createdAt))
      ? Number(raw.createdAt)
      : Date.now();
    const dueDate = parseDateValue(raw.dueDate) ? raw.dueDate : null;
    const priority = ['low', 'normal', 'high'].includes(raw.priority)
      ? raw.priority
      : 'normal';
    const projectId = typeof raw.projectId === 'string'
      && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(raw.projectId)
      ? raw.projectId
      : null;

    const completedAt = Number.isFinite(Number(raw.completedAt))
      ? Number(raw.completedAt)
      : status === 'done'
        ? createdAt
        : null;

    const archived = Boolean(raw.archived);
    const archivedAt = archived && Number.isFinite(Number(raw.archivedAt))
      ? Number(raw.archivedAt)
      : archived
        ? Date.now()
        : null;

    const updatedAt = Number.isFinite(Number(raw.updatedAt))
      ? Number(raw.updatedAt)
      : Number.isFinite(Number(raw.clientUpdatedAt))
        ? Number(raw.clientUpdatedAt)
        : createdAt;

    return {
      id: typeof raw.id === 'string' && raw.id ? raw.id : uid(),
      title: title.slice(0, 80),
      note,
      status,
      priority,
      tags: normalizeTags(raw.tags),
      dueDate,
      projectId,
      sortIndex: Number.isFinite(Number(raw.sortIndex)) ? Number(raw.sortIndex) : 0,
      createdAt,
      updatedAt,
      completedAt,
      archived,
      archivedAt,
      markdown: typeof raw.markdown === 'string' ? raw.markdown : '',
      checklist: Array.isArray(raw.checklist) ? raw.checklist : [],
      // Persisted tasks from older clients contain full details. Only an
      // explicit false from summary sync means markdown/checklist are placeholders.
      detailsLoaded: raw.detailsLoaded !== false,
      source: raw.source && typeof raw.source === 'object' ? raw.source : null
    };
  }

  function loadTasks() {
    if (!storageAvailable) {
      showStorageWarning();
      return seedTasks();
    }

    let raw;
    try {
      raw = window.localStorage.getItem(STORAGE_KEY);
    } catch (error) {
      storageAvailable = false;
      showStorageWarning();
      return seedTasks();
    }

    if (raw === null) {
      return seedTasks();
    }

    try {
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed) ? parsed : parsed.tasks;
      if (!Array.isArray(list)) throw new Error('Invalid task data');

      return list.map(normalizeTask).filter(Boolean);
    } catch (error) {
      window.console.warn('Flowday 读取本地数据失败，已使用示例任务。', error);
      return seedTasks();
    }
  }

  function activeTasks() {
    return tasks.filter((task) => !task.archived);
  }

  /* ----------------------------- 搜索、筛选与排序 ----------------------------- */

  function matchesFilters(task) {
    if (filters.quick === 'due' && !isDueOrOverdue(task)) return false;
    if (filters.quick === 'high' && task.priority !== 'high') return false;
    if (filters.projectId === 'none' && task.projectId) return false;
    if (
      filters.projectId
      && filters.projectId !== 'all'
      && filters.projectId !== 'none'
      && task.projectId !== filters.projectId
    ) return false;

    const query = filters.query.trim().toLowerCase();
    if (!query) return true;

    const checklistText = Array.isArray(task.checklist)
      ? task.checklist.map((item) => (typeof item === 'string' ? item : item?.text || '')).join(' ')
      : '';
    const sourceText = task.source
      ? [task.source.repo, task.source.prNumber ? `pr ${task.source.prNumber}` : '', task.source.url]
        .filter(Boolean).join(' ')
      : '';
    const haystack = [
      task.title,
      task.note,
      task.markdown,
      checklistText,
      task.tags.join(' '),
      sourceText,
      STATUS_LABELS[task.status],
      PRIORITY_LABELS[task.priority]
    ].join(' ').toLowerCase();

    return haystack.includes(query);
  }

  function isFiltering() {
    return Boolean(filters.query.trim())
      || filters.quick !== 'all'
      || (filters.projectId && filters.projectId !== 'all');
  }

  function readUrlState() {
    const params = new URLSearchParams(window.location.search);
    const query = params.get('q') || '';
    const quick = params.get('filter');
    const sort = params.get('sort');
    const project = params.get('project');

    if (project === 'all' || project === 'none' || /^[0-9a-f-]{36}$/i.test(project || '')) {
      filters.projectId = project;
      if (projectFilterInput && window.FlowdayProjects?.isProjectId?.(project)) {
        // Options may not be loaded yet; initializeFlowdayBoard refreshes them.
        projectFilterInput.value = project;
      }
    }

    if (query) {
      filters.query = query;
      if (searchInput) {
        searchInput.value = query;
        clearSearchButton.hidden = false;
      }
    }

    if (quick && ['all', 'due', 'high'].includes(quick)) {
      filters.quick = quick;
      filterButtons.forEach((button) => {
        const active = button.dataset.filter === quick;
        button.classList.toggle('is-active', active);
        button.setAttribute('aria-pressed', String(active));
      });
    }

    if (sort && ['manual', 'priority', 'due', 'created'].includes(sort)) {
      prefs.sortMode = sort;
      if (sortSelect) sortSelect.value = sort;
    }
  }

  function writeUrlState({ replace = true } = {}) {
    const params = new URLSearchParams(window.location.search);

    if (filters.query.trim()) params.set('q', filters.query.trim());
    else params.delete('q');

    if (filters.quick !== 'all') params.set('filter', filters.quick);
    else params.delete('filter');

    if (filters.projectId && filters.projectId !== 'all') params.set('project', filters.projectId);
    else params.delete('project');

    if (prefs.sortMode && prefs.sortMode !== 'manual') params.set('sort', prefs.sortMode);
    else params.delete('sort');

    const queryString = params.toString();
    const nextUrl = `${window.location.pathname}${queryString ? `?${queryString}` : ''}${window.location.hash}`;
    const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;

    if (nextUrl !== currentUrl) {
      window.history[replace ? 'replaceState' : 'pushState'](null, '', nextUrl);
    }
  }

  function applyViewConfig(config = {}) {
    filters.query = typeof config.query === 'string' ? config.query : '';
    filters.quick = ['all', 'due', 'high'].includes(config.quick) ? config.quick : 'all';
    filters.projectId = config.projectId === 'none'
      || window.FlowdayProjects?.isProjectId?.(config.projectId)
      ? config.projectId
      : 'all';

    if (projectFilterInput) projectFilterInput.value = filters.projectId;

    if (['manual', 'priority', 'due', 'created'].includes(config.sort)) {
      prefs.sortMode = config.sort;
      sortSelect.value = config.sort;
      savePrefs();
      sortTasks(prefs.sortMode);
    }

    searchInput.value = filters.query;
    clearSearchButton.hidden = !filters.query;
    setQuickFilter(filters.quick);
    writeUrlState();
    render();
  }

  function compareByPriority(a, b) {
    const weightDiff = PRIORITY_WEIGHT[a.priority] - PRIORITY_WEIGHT[b.priority];
    if (weightDiff !== 0) return weightDiff;

    const dateA = parseDateValue(a.dueDate)?.getTime() ?? Number.POSITIVE_INFINITY;
    const dateB = parseDateValue(b.dueDate)?.getTime() ?? Number.POSITIVE_INFINITY;
    if (dateA !== dateB) return dateA - dateB;

    return b.createdAt - a.createdAt;
  }

  function compareByDue(a, b) {
    const dateA = parseDateValue(a.dueDate)?.getTime() ?? Number.POSITIVE_INFINITY;
    const dateB = parseDateValue(b.dueDate)?.getTime() ?? Number.POSITIVE_INFINITY;
    if (dateA !== dateB) return dateA - dateB;
    return PRIORITY_WEIGHT[a.priority] - PRIORITY_WEIGHT[b.priority];
  }

  function sortTasks(mode) {
    if (mode === 'manual') return;

    const archivedTasks = tasks.filter((task) => task.archived);
    const sortedActive = [];

    STATUSES.forEach((status) => {
      const group = activeTasks()
        .filter((task) => task.status === status);

      if (mode === 'priority') group.sort(compareByPriority);
      if (mode === 'due') group.sort(compareByDue);
      if (mode === 'created') group.sort((a, b) => b.createdAt - a.createdAt);

      sortedActive.push(...group);
    });

    tasks = [...sortedActive, ...archivedTasks];
  }

  function setQuickFilter(filterName) {
    filters.quick = filterName;

    filterButtons.forEach((button) => {
      const active = button.dataset.filter === filterName;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    });

    applyFiltersToDom();
    writeUrlState();
  }

  /* ----------------------------- 任务卡片渲染 ----------------------------- */

  function createIconButton(label, icon, onClick) {
    const button = createElement('button', 'icon-btn');
    button.type = 'button';
    button.innerHTML = icon;
    button.setAttribute('aria-label', label);
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      onClick();
    });
    return button;
  }

  function createMetaChip(className, icon, text) {
    const chip = createElement('span', `meta-chip ${className}`.trim());
    chip.innerHTML = icon;
    chip.append(document.createTextNode(text));
    return chip;
  }

  function createTaskCard(task, index) {
    const card = createElement('article', 'task-card');
    card.dataset.id = task.id;
    card.dataset.status = task.status;
    card.dataset.priority = task.priority;
    card.tabIndex = 0;
    card.classList.toggle('is-selected', selectedTaskIds.has(task.id));
    if (bulkMode) card.classList.add('is-bulk-selectable');
    card.setAttribute('role', 'group');
    card.setAttribute(
      'aria-label',
      `${task.title}，${STATUS_LABELS[task.status]}，${PRIORITY_LABELS[task.priority]}。按 Enter 编辑，也可以拖拽卡片调整状态。`
    );

    const top = createElement('div', 'card-top');

    if (bulkMode) {
      const selectLabel = createElement('label', 'card-select');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = selectedTaskIds.has(task.id);
      checkbox.setAttribute('aria-label', `选择任务：${task.title}`);
      checkbox.addEventListener('click', (event) => event.stopPropagation());
      checkbox.addEventListener('change', () => {
        toggleTaskSelection(task.id, checkbox.checked);
      });
      selectLabel.append(checkbox);
      top.append(selectLabel);
    }

    top.append(createElement('span', 'card-index', pad(index + 1)));

    const actions = createElement('div', 'card-actions');
    actions.append(
      createIconButton(`编辑任务：${task.title}`, ICONS.edit, () => openEditDialog(task.id)),
      createIconButton(`删除任务：${task.title}`, ICONS.trash, () => deleteTask(task.id))
    );
    top.append(actions);

    card.append(top, createElement('h3', 'card-title', task.title));

    if (task.note) {
      card.append(createElement('p', 'card-note', task.note));
    }

    const projectBadge = window.FlowdayProjects?.badge?.(task.projectId);
    if (projectBadge) {
      const projectRow = createElement('div', 'card-project-row');
      projectRow.append(projectBadge);
      card.append(projectRow);
    }

    if (task.tags.length) {
      const tagRow = createElement('div', 'tag-row');
      const visibleTags = task.tags.slice(0, 3);
      visibleTags.forEach((tag) => {
        tagRow.append(createElement('span', 'tag-chip', `#${tag}`));
      });

      if (task.tags.length > visibleTags.length) {
        tagRow.append(createElement('span', 'tag-chip tag-more', `+${task.tags.length - visibleTags.length}`));
      }
      card.append(tagRow);
    }

    const deliveryRow = createElement('div', 'delivery-badges');
    deliveryRow.dataset.deliveryTask = task.id;

    const footer = createElement('div', 'card-footer');
    const meta = createElement('div', 'card-meta');

    const dueInfo = getDueInfo(task);
    if (dueInfo) {
      const dueChip = createMetaChip(
        `due-chip due-chip--${dueInfo.tone}`,
        ICONS.calendar,
        dueInfo.label
      );
      if (dueInfo.tone === 'overdue' && task.status !== 'done') {
        dueChip.setAttribute('title', '该任务已超过截止日期');
      }
      meta.append(dueChip);
    }

    const priorityChip = createMetaChip(
      `priority-chip priority-chip--${task.priority}`,
      ICONS.flag,
      task.priority === 'high' ? '高优先级' : task.priority === 'low' ? '低优先级' : '中优先级'
    );
    meta.append(priorityChip);

    const handle = createElement('span', 'drag-handle');
    handle.innerHTML = ICONS.grip;
    handle.setAttribute('aria-hidden', 'true');

    footer.append(meta, handle);
    card.append(deliveryRow, footer);

    card.addEventListener('click', (event) => {
      if (bulkMode && !event.target.closest('button, a, input, textarea, select, label')) {
        toggleTaskSelection(task.id);
      }
    });
    card.addEventListener('pointerdown', (event) => handleCardPointerDown(event, card));
    card.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.target.closest('button, input, label')) {
        event.preventDefault();
        if (bulkMode) toggleTaskSelection(task.id);
        else openEditDialog(task.id);
      }
    });
    card.addEventListener('dblclick', (event) => {
      if (!event.target.closest('button')) openEditDialog(task.id);
    });

    return card;
  }

  function render(options = {}) {
    const { initial = false, highlightId = null } = options;
    const activeCardId = options.focusCardId ||
      (document.activeElement?.closest?.('.task-card')?.dataset.id || null);
    const restoreCardFocus = Boolean(
      activeCardId &&
      document.activeElement !== searchInput &&
      !document.querySelector('dialog[open]')
    );

    STATUSES.forEach((status) => {
      const list = listElements[status];
      list.replaceChildren();

      const group = activeTasks().filter((task) => task.status === status);
      group.forEach((task, index) => {
        list.append(createTaskCard(task, index));
      });
    });

    applyFiltersToDom();
    updateProgress();
    updateBulkBar();

    if (initial) {
      const cards = Array.from(board.querySelectorAll('.task-card:not(.is-filtered-out)'));
      cards.forEach((card, index) => {
        card.classList.add('is-entering');
        card.style.animationDelay = `${110 + Math.min(index, 8) * 45}ms`;
        const clearAnimation = () => {
          card.classList.remove('is-entering');
          card.style.animationDelay = '';
          card.removeEventListener('animationend', clearAnimation);
        };
        card.addEventListener('animationend', clearAnimation);
      });
    }

    if (highlightId) {
      requestAnimationFrame(() => highlightCard(highlightId));
    }

    if (restoreCardFocus && activeCardId) {
      const focusId = activeCardId;
      requestAnimationFrame(() => {
        if (document.querySelector('dialog[open]') || document.activeElement === searchInput) return;
        findCardElement(focusId)?.focus({ preventScroll: true });
      });
    }

    updatePendingSyncNote();
    window.dispatchEvent(new CustomEvent('flowday:board-rendered'));
  }

  function highlightCard(id) {
    const card = findCardElement(id);
    if (!card) return;

    card.classList.remove('is-filtered-out', 'is-entering');
    void card.offsetWidth;
    card.classList.add('is-entering');

    const rect = card.getBoundingClientRect();
    const inView = rect.top >= 100 && rect.bottom <= window.innerHeight - 30;
    if (!inView) {
      card.scrollIntoView({
        behavior: reducedMotion ? 'auto' : 'smooth',
        block: 'center',
        inline: 'nearest'
      });
    }

    window.setTimeout(() => card.classList.remove('is-entering'), 620);
  }

  function applyFiltersToDom() {
    const filtering = isFiltering();

    STATUSES.forEach((status) => {
      const allInStatus = activeTasks().filter((task) => task.status === status);
      const cards = Array.from(listElements[status].querySelectorAll('.task-card'));
      let visibleCount = 0;
      let visibleIndex = 0;

      cards.forEach((card) => {
        const task = findTask(card.dataset.id);
        const visible = Boolean(task && matchesFilters(task));

        card.classList.toggle('is-filtered-out', !visible);

        if (visible) {
          visibleCount += 1;
          visibleIndex += 1;
          const indexElement = card.querySelector('.card-index');
          if (indexElement) indexElement.textContent = pad(visibleIndex);
        }
      });

      if (filtering && visibleCount !== allInStatus.length) {
        countElements[status].textContent = `${visibleCount}/${allInStatus.length}`;
      } else if (filtering) {
        countElements[status].textContent = `${pad(visibleCount)}`;
      } else {
        countElements[status].textContent = pad(allInStatus.length);
      }

      if (allInStatus.length === 0) {
        emptyElements[status].innerHTML = defaultEmptyHTML[status];
        emptyElements[status].hidden = false;
      } else if (visibleCount === 0) {
        emptyElements[status].textContent = '没有符合搜索或筛选条件的任务';
        emptyElements[status].hidden = false;
      } else {
        emptyElements[status].hidden = true;
      }
    });

    updateFilterCounts();
  }

  function updateFilterCounts() {
    const active = activeTasks();
    filterCounts.all.textContent = String(active.length);
    filterCounts.due.textContent = String(active.filter(isDueOrOverdue).length);
    filterCounts.high.textContent = String(active.filter((task) => task.priority === 'high').length);
  }

  /* ----------------------------- 进度与日期 ----------------------------- */

  function getCounts() {
    return activeTasks().reduce(
      (counts, task) => {
        if (counts[task.status] !== undefined) counts[task.status] += 1;
        return counts;
      },
      { todo: 0, doing: 0, done: 0 }
    );
  }

  function buildSegments() {
    const fragment = document.createDocumentFragment();
    for (let index = 0; index < SEGMENT_COUNT; index += 1) {
      fragment.append(createElement('span', 'segment'));
    }
    segmentsElement.replaceChildren(fragment);
  }

  function animatePercent(target) {
    if (percentFrame) cancelAnimationFrame(percentFrame);

    if (reducedMotion) {
      displayedPercent = target;
      percentNumber.textContent = String(target);
      return;
    }

    const start = displayedPercent;
    if (start === target) {
      percentNumber.textContent = String(target);
      return;
    }

    const duration = 620;
    const startedAt = performance.now();

    const tick = (now) => {
      const progress = Math.min(1, (now - startedAt) / duration);
      const eased = 1 - Math.pow(1 - progress, 4);
      const value = Math.round(start + (target - start) * eased);
      percentNumber.textContent = String(value);

      if (progress < 1) {
        percentFrame = requestAnimationFrame(tick);
      } else {
        displayedPercent = target;
        percentNumber.textContent = String(target);
        percentFrame = 0;
      }
    };

    percentFrame = requestAnimationFrame(tick);
  }

  function updateProgress() {
    const counts = getCounts();
    const active = activeTasks();
    const total = active.length;
    const done = counts.done;
    const percent = total === 0 ? 0 : Math.round((done / total) * 100);

    animatePercent(percent);

    fractionText.textContent = `${pad(done)} / ${pad(total)}`;
    legend.todo.textContent = String(counts.todo);
    legend.doing.textContent = String(counts.doing);
    legend.done.textContent = String(counts.done);

    if (total === 0) {
      summaryText.textContent = '今天还没有任务，从第一条开始安排节奏。';
    } else {
      const doingPart = counts.doing > 0 ? ` · ${counts.doing} 项进行中` : '';
      summaryText.textContent = `共 ${total} 项任务 · ${done} 项已完成${doingPart}`;
    }

    const filledSegments = total === 0
      ? 0
      : Math.round((done / total) * SEGMENT_COUNT);

    Array.from(segmentsElement.children).forEach((segment, index) => {
      segment.classList.toggle('is-filled', index < filledSegments);
    });

    progressBar.setAttribute('aria-valuenow', String(percent));
    progressBar.setAttribute('aria-valuetext', `已完成 ${percent}%，${done} 项，共 ${total} 项`);
    updateFilterCounts();
  }

  function renderDate() {
    try {
      const formatter = new Intl.DateTimeFormat('zh-CN', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        weekday: 'long'
      });
      const now = new Date();
      dateElement.dateTime = toDateValue(now);
      dateElement.textContent = formatter.format(now);
    } catch (error) {
      const now = new Date();
      dateElement.textContent = `${now.getFullYear()} 年 ${now.getMonth() + 1} 月 ${now.getDate()} 日`;
    }
  }

  /* ----------------------------- 任务弹窗 ----------------------------- */

  function clearTitleError() {
    titleError.hidden = true;
    titleInput.removeAttribute('aria-invalid');
  }

  function setDialogMode(mode, task, status) {
    dialog.dataset.mode = mode;

    if (mode === 'edit' && task) {
      dialog.dataset.taskId = task.id;
      dialogEyebrow.textContent = '编辑任务';
      dialogTitle.textContent = '调整标题、日期、标签或状态';
      saveTaskButton.textContent = '保存修改';
      titleInput.value = task.title;
      noteInput.value = task.note || '';
      tagsInput.value = task.tags.join(', ');
      dueDateInput.value = task.dueDate || '';
      priorityInput.value = task.priority || 'normal';
      if (projectInput) {
        window.FlowdayProjects?.fillSelect?.(projectInput, task.projectId || '');
        projectInput.value = task.projectId || '';
      }
      status = task.status;
    } else {
      delete dialog.dataset.taskId;
      dialogEyebrow.textContent = '新建任务';
      dialogTitle.textContent = '记下接下来要做的事';
      saveTaskButton.textContent = '添加任务';
      titleInput.value = '';
      noteInput.value = '';
      tagsInput.value = '';
      dueDateInput.value = dateOffsetValue(0);
      priorityInput.value = 'normal';
      if (projectInput) {
        const defaultProject = window.FlowdayProjects?.isProjectId?.(filters.projectId)
          ? filters.projectId
          : '';
        window.FlowdayProjects?.fillSelect?.(projectInput, defaultProject);
        projectInput.value = defaultProject;
      }
    }

    const statusValue = STATUSES.includes(status) ? status : 'todo';
    const statusRadio = taskForm.querySelector(`input[name="status"][value="${statusValue}"]`);
    if (statusRadio) statusRadio.checked = true;

    clearTitleError();
  }

  function openCreateDialog(status = 'todo') {
    if (dialog.open) return;
    setDialogMode('create', null, status);
    dialog.showModal();
    requestAnimationFrame(() => titleInput.focus());
  }

  function openEditDialog(taskId) {
    if (dialog.open) return;
    const task = findTask(taskId);
    if (!task || task.archived) return;

    setDialogMode('edit', task, task.status);
    dialog.showModal();
    requestAnimationFrame(() => {
      titleInput.focus();
      const length = titleInput.value.length;
      titleInput.setSelectionRange(length, length);
    });
  }

  function requestModalClose(modal) {
    if (!modal.open || modal.classList.contains('is-closing')) return;

    if (reducedMotion) {
      modal.close();
      return;
    }

    modal.classList.add('is-closing');
    const timer = window.setTimeout(() => modal.close(), 165);
    modalCloseTimers.set(modal, timer);
  }

  async function saveDialogTask(event) {
    event.preventDefault();

    const title = titleInput.value.trim();
    if (!title) {
      titleError.hidden = false;
      titleInput.setAttribute('aria-invalid', 'true');
      titleInput.focus();
      return;
    }

    const mode = dialog.dataset.mode || 'create';
    let savedId = dialog.dataset.taskId || null;
    let existingDetail = null;
    let detailsReady = true;

    // Summary sync omits markdown/checklist. Before saving an edit, join the
    // in-flight detail request so empty placeholders cannot overwrite server data.
    if (mode === 'edit' && savedId) {
      const existing = findTask(savedId);
      if (existing && existing.detailsLoaded !== true) {
        try {
          const detailed = await ensureTaskDetail(savedId);
          existingDetail = detailed;
          if (detailed) {
            const markdownHidden = document.querySelector('#taskMarkdownInput');
            const checklistHidden = document.querySelector('#taskChecklistInput');
            if (markdownHidden) markdownHidden.value = detailed.markdown || '';
            if (checklistHidden) {
              checklistHidden.value = JSON.stringify(Array.isArray(detailed.checklist) ? detailed.checklist : []);
            }
          }
        } catch {
          detailsReady = false;
        }
      } else if (existing) {
        existingDetail = existing;
      }
    }

    const note = noteInput.value.trim().slice(0, 220);
    let markdown = existingDetail?.markdown;
    if (markdown === undefined || markdown === null) {
      markdown = document.querySelector('#taskMarkdownInput')?.value || '';
    }
    let checklist = Array.isArray(existingDetail?.checklist) ? existingDetail.checklist : null;
    if (!checklist) {
      try {
        const parsedChecklist = JSON.parse(document.querySelector('#taskChecklistInput')?.value || '[]');
        if (Array.isArray(parsedChecklist)) checklist = parsedChecklist;
      } catch {
        checklist = [];
      }
    }
    if (!detailsReady) {
      showToast('任务详情尚未加载成功；请重试，或先复制笔记/清单内容后取消。本次未保存，避免覆盖云端详情。');
      return;
    }

    const tags = normalizeTags(tagsInput.value);
    const dueDate = parseDateValue(dueDateInput.value) ? dueDateInput.value : null;
    const priority = ['low', 'normal', 'high'].includes(priorityInput.value)
      ? priorityInput.value
      : 'normal';
    const projectId = window.FlowdayProjects?.isProjectId?.(projectInput?.value)
      ? projectInput.value
      : null;

    const statusInput = taskForm.querySelector('input[name="status"]:checked');
    const status = statusInput ? statusInput.value : 'todo';

    if (mode === 'edit' && savedId) {
      const task = findTask(savedId);
      if (task) {
        const previousStatus = task.status;
        task.title = title.slice(0, 80);
        task.note = note;
        if (detailsReady) {
          task.markdown = markdown;
          task.checklist = checklist;
          task.detailsLoaded = true;
        } else {
          // Detail GET failed. Keep the pending flag so sync omits large fields
          // and the server preserves the stored markdown/checklist.
          task.detailsLoaded = false;
        }
        task.tags = tags;
        task.dueDate = dueDate;
        task.priority = priority;
        task.projectId = projectId;
        task.status = status;

        if (previousStatus !== status) {
          task.completedAt = status === 'done' ? Date.now() : null;
        }
      }
    } else {
      const createdAt = Date.now();
      const task = {
        id: uid(),
        title: title.slice(0, 80),
        note,
        markdown,
        checklist,
        detailsLoaded: true,
        tags,
        dueDate,
        priority,
        projectId,
        status,
        createdAt,
        completedAt: status === 'done' ? createdAt : null,
        archived: false,
        archivedAt: null
      };
      tasks.push(task);
      savedId = task.id;
    }

    if (mode !== 'edit') {
      filters.query = '';
      filters.quick = 'all';
      searchInput.value = '';
      clearSearchButton.hidden = true;
      filterButtons.forEach((button) => {
        const active = button.dataset.filter === 'all';
        button.classList.toggle('is-active', active);
        button.setAttribute('aria-pressed', String(active));
      });
    }

    persistTasks();
    sortTasks(prefs.sortMode);
    render();
    pendingHighlightId = savedId;
    requestModalClose(dialog);
  }

  /* ----------------------------- 轻提示与撤销 ----------------------------- */

  function showToast(message, actionLabel, actionHandler, duration = TOAST_MS) {
    window.clearTimeout(toastTimer);
    window.clearTimeout(toastHideTimer);

    toastMessage.textContent = message;
    toastActionHandler = typeof actionHandler === 'function' ? actionHandler : null;

    if (actionLabel && toastActionHandler) {
      toastActionButton.textContent = actionLabel;
      toastActionButton.hidden = false;
    } else {
      toastActionButton.hidden = true;
    }

    toast.hidden = false;
    requestAnimationFrame(() => toast.classList.add('is-visible'));

    toastTimer = window.setTimeout(hideToast, duration);
  }

  function hideToast() {
    window.clearTimeout(toastTimer);
    toast.classList.remove('is-visible');

    window.clearTimeout(toastHideTimer);
    toastHideTimer = window.setTimeout(() => {
      if (!toast.classList.contains('is-visible')) {
        toast.hidden = true;
        toastActionHandler = null;
      }
    }, reducedMotion ? 20 : 260);
  }

  toastActionButton.addEventListener('click', () => {
    if (toastActionHandler) toastActionHandler();
  });

  /* ----------------------------- 删除与恢复 ----------------------------- */

  function deleteTask(taskId) {
    const index = tasks.findIndex((task) => task.id === taskId);
    if (index === -1) return;

    const [removedTask] = tasks.splice(index, 1);
    markTaskDeleted(taskId);
    persistTasks();
    updateProgress();

    const card = findCardElement(taskId);
    let cardRemoved = false;

    const removeCard = () => {
      if (cardRemoved || !card) {
        applyFiltersToDom();
        return;
      }
      cardRemoved = true;
      card.remove();
      applyFiltersToDom();
    };

    if (card && !reducedMotion) {
      card.classList.add('is-removing');
      card.addEventListener('animationend', function handleRemove(event) {
        if (event.animationName === 'card-out') {
          card.removeEventListener('animationend', handleRemove);
          removeCard();
        }
      });
      window.setTimeout(removeCard, 300);
    } else {
      removeCard();
    }

    showToast(`已删除「${removedTask.title}」`, '撤销', () => {
      unmarkTaskDeleted(taskId);
      removedTask.updatedAt = clockNow();
      const insertIndex = Math.max(0, Math.min(index, tasks.length));
      tasks.splice(insertIndex, 0, removedTask);
      persistTasks();
      render({ highlightId: removedTask.id });
      hideToast();
    });
  }

  /* ----------------------------- 归档 ----------------------------- */

  function archiveCompletedTasks() {
    const completed = activeTasks().filter((task) => task.status === 'done');

    if (completed.length === 0) {
      showToast('当前没有已完成任务可归档');
      return;
    }

    const archivedIds = completed.map((task) => task.id);
    const archivedAt = Date.now();

    completed.forEach((task) => {
      task.archived = true;
      task.archivedAt = archivedAt;
    });

    persistTasks();
    render();

    showToast(
      `已归档 ${completed.length} 项完成任务`,
      '撤销',
      () => {
        tasks.forEach((task) => {
          if (archivedIds.includes(task.id)) {
            task.archived = false;
            task.archivedAt = null;
          }
        });
        persistTasks();
        render();
        hideToast();
      }
    );
  }

  function restoreArchivedTask(taskId) {
    const task = findTask(taskId);
    if (!task) return;

    task.archived = false;
    task.archivedAt = null;
    persistTasks();
    render();
    renderArchiveList();
  }

  function restoreAllArchivedTasks() {
    const archived = tasks.filter((task) => task.archived);
    if (archived.length === 0) return;

    archived.forEach((task) => {
      task.archived = false;
      task.archivedAt = null;
    });

    persistTasks();
    render();
    renderArchiveList();
  }

  function permanentlyDeleteArchived(taskId) {
    const index = tasks.findIndex((task) => task.id === taskId);
    if (index === -1) return;

    const [removedTask] = tasks.splice(index, 1);
    markTaskDeleted(taskId);
    persistTasks();
    renderArchiveList();
    updateProgress();

    showToast(`已永久删除「${removedTask.title}」`, '撤销', () => {
      unmarkTaskDeleted(taskId);
      removedTask.updatedAt = clockNow();
      const insertIndex = Math.max(0, Math.min(index, tasks.length));
      tasks.splice(insertIndex, 0, removedTask);
      persistTasks();
      renderArchiveList();
      updateProgress();
      hideToast();
    });
  }

  function renderArchiveList() {
    const archived = tasks
      .filter((task) => task.archived)
      .sort((a, b) => (b.archivedAt || 0) - (a.archivedAt || 0));

    archiveList.replaceChildren();
    restoreAllArchiveButton.hidden = archived.length === 0;

    if (archived.length === 0) {
      const empty = createElement('div', 'archive-empty', '还没有归档任务。');
      archiveList.append(empty);
      archiveSummary.textContent = '归档任务会从看板隐藏，但仍保留在本地备份中。';
      return;
    }

    archiveSummary.textContent = `共 ${archived.length} 项归档任务，可恢复到看板或永久删除。`;

    archived.forEach((task) => {
      const item = createElement('div', 'archive-item');
      const main = createElement('div', 'archive-item-main');
      main.append(createElement('h3', 'archive-item-title', task.title));

      const metaParts = [];
      if (task.archivedAt) metaParts.push(`归档于 ${formatTimestamp(task.archivedAt)}`);
      if (task.dueDate) metaParts.push(`截止 ${formatDueShort(task.dueDate)}`);
      if (task.tags.length) metaParts.push(task.tags.map((tag) => `#${tag}`).join(' '));

      main.append(createElement('p', 'archive-item-meta', metaParts.join(' · ') || '已完成'));

      const actions = createElement('div', 'archive-item-actions');
      actions.append(
        createIconButton(`恢复任务：${task.title}`, ICONS.restore, () => restoreArchivedTask(task.id)),
        createIconButton(`永久删除：${task.title}`, ICONS.trash, () => permanentlyDeleteArchived(task.id))
      );

      item.append(main, actions);
      archiveList.append(item);
    });
  }

  function openArchiveDialog() {
    if (archiveDialog.open) return;
    renderArchiveList();
    archiveDialog.showModal();
  }

  /* ----------------------------- 导入与导出 ----------------------------- */

  function downloadFile(content, filename, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 800);
  }

  function fileStamp() {
    return toDateValue(new Date());
  }

  function exportJSON() {
    const payload = {
      app: 'Flowday',
      version: 2,
      exportedAt: new Date().toISOString(),
      tasks
    };

    downloadFile(
      JSON.stringify(payload, null, 2),
      `flowday-backup-${fileStamp()}.json`,
      'application/json;charset=utf-8'
    );

    showToast(`已导出 ${tasks.length} 项任务`);
  }

  function csvCell(value) {
    const string = value === null || value === undefined ? '' : String(value);
    return `"${string.replace(/"/g, '""')}"`;
  }

  function exportCSV() {
    const headers = [
      'id', 'title', 'note', 'status', 'priority', 'tags',
      'dueDate', 'archived', 'createdAt', 'completedAt', 'archivedAt'
    ];

    const rows = tasks.map((task) => [
      task.id,
      task.title,
      task.note,
      STATUS_LABELS[task.status] || task.status,
      PRIORITY_LABELS[task.priority] || task.priority,
      task.tags.join(';'),
      task.dueDate || '',
      task.archived ? '是' : '否',
      new Date(task.createdAt).toISOString(),
      task.completedAt ? new Date(task.completedAt).toISOString() : '',
      task.archivedAt ? new Date(task.archivedAt).toISOString() : ''
    ].map(csvCell).join(','));

    const csv = `\uFEFF${headers.join(',')}\n${rows.join('\n')}`;
    downloadFile(csv, `flowday-tasks-${fileStamp()}.csv`, 'text/csv;charset=utf-8');
    showToast(`已导出 ${tasks.length} 项任务`);
  }

  /* ----------------------------- 数据菜单 ----------------------------- */

  function closeDataMenu() {
    if (dataMenu.hidden) return;
    dataMenu.classList.remove('is-open');
    dataMenuButton.setAttribute('aria-expanded', 'false');

    if (reducedMotion) {
      dataMenu.hidden = true;
      return;
    }

    window.setTimeout(() => {
      if (!dataMenu.classList.contains('is-open')) dataMenu.hidden = true;
    }, 150);
  }

  function toggleDataMenu() {
    const willOpen = dataMenu.hidden;

    if (willOpen) {
      dataMenu.hidden = false;
      requestAnimationFrame(() => dataMenu.classList.add('is-open'));
      dataMenuButton.setAttribute('aria-expanded', 'true');
    } else {
      closeDataMenu();
    }
  }

  function handleDataAction(action) {
    closeDataMenu();

    if (action === 'export-json') exportJSON();
    if (action === 'export-csv') exportCSV();

    if (action === 'archive-done') archiveCompletedTasks();
    if (action === 'open-archive') openArchiveDialog();
    if (action === 'capture-tokens') {
      window.dispatchEvent(new CustomEvent('flowday:open-tokens'));
    }
  }

  /* ----------------------------- 指针拖拽 ----------------------------- */

  function handleCardPointerDown(event, card) {
    if (event.button !== 0) return;
    if (card.classList.contains('is-removing')) return;
    if (event.target.closest('button, a, input, textarea, select, [data-no-drag]')) return;

    // 触屏设备从专用手柄发起拖拽，保留卡片主体的纵向页面滚动。
    if (event.pointerType === 'touch' && !event.target.closest('.drag-handle')) return;

    dragState = {
      card,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      started: false,
      ghost: null,
      targetStatus: card.dataset.status,
      activeColumn: columnElements[card.dataset.status] || null,
      autoScrollFrame: 0
    };

    window.addEventListener('pointermove', handlePointerMove, { passive: false });
    window.addEventListener('pointerup', handlePointerUp, { once: true });
    window.addEventListener('pointercancel', handlePointerCancel, { once: true });

    try {
      card.setPointerCapture(event.pointerId);
    } catch (error) {
      // 某些浏览器在特定指针类型下不支持捕获，window 监听仍可工作。
    }
  }

  function beginDrag(event) {
    if (!dragState) return;

    const { card } = dragState;
    const rect = card.getBoundingClientRect();

    card.classList.add('is-drag-source');

    const ghost = card.cloneNode(true);
    ghost.classList.remove('is-entering', 'is-removing', 'is-drag-source', 'is-filtered-out');
    ghost.classList.add('drag-ghost');
    ghost.style.width = `${rect.width}px`;
    ghost.style.left = `${rect.left}px`;
    ghost.style.top = `${rect.top}px`;
    ghost.setAttribute('aria-hidden', 'true');

    document.body.append(ghost);
    document.body.classList.add('is-dragging');

    dragState.started = true;
    dragState.ghost = ghost;

    positionDragGhost(event.clientX, event.clientY);
    updateDropPosition(event.clientX, event.clientY);
    dragState.autoScrollFrame = requestAnimationFrame(autoScrollLoop);
  }

  function positionDragGhost(clientX, clientY) {
    if (!dragState || !dragState.ghost) return;

    const deltaX = clientX - dragState.startX;
    const deltaY = clientY - dragState.startY;
    const tilt = Math.max(-2, Math.min(2, deltaX / 90));

    dragState.ghost.style.transform =
      `translate3d(${deltaX}px, ${deltaY}px, 0) rotate(${tilt}deg) scale(1.015)`;
  }

  function findInsertBeforeCard(list, clientY) {
    const cards = Array.from(
      list.querySelectorAll('.task-card:not(.is-drag-source):not(.is-filtered-out)')
    );

    for (const otherCard of cards) {
      const rect = otherCard.getBoundingClientRect();
      const middle = rect.top + rect.height / 2;
      if (clientY < middle) return otherCard;
    }

    return null;
  }

  function updateEmptyStatesDuringDrag() {
    STATUSES.forEach((status) => {
      const count = listElements[status].querySelectorAll(
        '.task-card:not(.is-filtered-out)'
      ).length;
      emptyElements[status].hidden = count > 0;
    });
  }

  function updateDropPosition(clientX, clientY) {
    if (!dragState || !dragState.started) return;

    const elementUnderPointer = document.elementFromPoint(clientX, clientY);
    const targetColumn = elementUnderPointer
      ? elementUnderPointer.closest('.column')
      : null;

    if (!targetColumn || !board.contains(targetColumn)) return;

    const status = targetColumn.dataset.status;
    const list = listElements[status];
    const referenceCard = findInsertBeforeCard(list, clientY);

    if (referenceCard) {
      if (referenceCard.previousElementSibling !== dragState.card) {
        list.insertBefore(dragState.card, referenceCard);
      }
    } else if (list.lastElementChild !== dragState.card) {
      list.append(dragState.card);
    }

    if (dragState.activeColumn !== targetColumn) {
      Object.values(columnElements).forEach((column) => {
        column.classList.remove('is-drop-target');
      });
      targetColumn.classList.add('is-drop-target');
      dragState.activeColumn = targetColumn;
    }

    if (dragState.targetStatus !== status) {
      dragState.targetStatus = status;
      dragState.card.dataset.status = status;
    }

    updateEmptyStatesDuringDrag();
  }

  function autoScrollLoop() {
    if (!dragState || !dragState.started) return;

    const edgeSize = 74;
    const { lastY } = dragState;
    let scrollSpeed = 0;

    if (lastY < edgeSize) {
      const ratio = (edgeSize - lastY) / edgeSize;
      scrollSpeed = -Math.ceil(5 + ratio * 13);
    } else if (lastY > window.innerHeight - edgeSize) {
      const ratio = (lastY - (window.innerHeight - edgeSize)) / edgeSize;
      scrollSpeed = Math.ceil(5 + ratio * 13);
    }

    if (scrollSpeed !== 0) {
      window.scrollBy(0, scrollSpeed);
      updateDropPosition(dragState.lastX, dragState.lastY);
    }

    dragState.autoScrollFrame = requestAnimationFrame(autoScrollLoop);
  }

  function handlePointerMove(event) {
    if (!dragState || event.pointerId !== dragState.pointerId) return;

    dragState.lastX = event.clientX;
    dragState.lastY = event.clientY;

    if (!dragState.started) {
      const distance = Math.hypot(
        event.clientX - dragState.startX,
        event.clientY - dragState.startY
      );
      if (distance < 7) return;
      beginDrag(event);
    }

    if (dragState.started) {
      event.preventDefault();
      positionDragGhost(event.clientX, event.clientY);
      updateDropPosition(event.clientX, event.clientY);
    }
  }

  function commitBoardOrder() {
    const previousStatusById = new Map(tasks.map((task) => [task.id, task.status]));
    const taskById = new Map(tasks.map((task) => [task.id, task]));
    const nextOrder = [];

    STATUSES.forEach((status) => {
      const cards = listElements[status].querySelectorAll('.task-card');
      cards.forEach((card) => {
        const task = taskById.get(card.dataset.id);
        if (!task) return;

        const previousStatus = previousStatusById.get(task.id);
        task.status = status;

        if (previousStatus !== status) {
          task.completedAt = status === 'done' ? Date.now() : null;
        }

        nextOrder.push(task);
      });
    });

    // 归档任务和未进入当前 DOM 的任务需要保留在数据中。
    tasks.forEach((task) => {
      if (!nextOrder.includes(task)) nextOrder.push(task);
    });

    tasks = nextOrder;

    if (prefs.sortMode !== 'manual') {
      prefs.sortMode = 'manual';
      sortSelect.value = 'manual';
      savePrefs();
    }

    persistTasks();
  }

  function cleanupDragVisuals() {
    if (!dragState) return;

    const { card, ghost, autoScrollFrame, pointerId } = dragState;

    if (autoScrollFrame) cancelAnimationFrame(autoScrollFrame);

    if (card) {
      card.classList.remove('is-drag-source');
      try {
        card.releasePointerCapture(pointerId);
      } catch (error) {
        // 指针捕获可能已经释放。
      }
    }

    if (ghost && ghost.parentNode) ghost.remove();

    Object.values(columnElements).forEach((column) => {
      column.classList.remove('is-drop-target');
    });

    document.body.classList.remove('is-dragging');
    window.removeEventListener('pointermove', handlePointerMove);
    window.removeEventListener('pointercancel', handlePointerCancel);
  }

  function handlePointerUp(event) {
    if (!dragState || event.pointerId !== dragState.pointerId) return;

    if (!dragState.started) {
      cleanupDragVisuals();
      dragState = null;
      return;
    }

    const card = dragState.card;
    const finalList = card.closest('.card-list');
    const finalStatus = finalList ? finalList.dataset.statusList : dragState.targetStatus;

    if (finalStatus) {
      card.dataset.status = finalStatus;
      dragState.targetStatus = finalStatus;
    }

    commitBoardOrder();
    cleanupDragVisuals();
    applyFiltersToDom();
    updateProgress();

    if (!reducedMotion && card.animate) {
      card.animate(
        [{ transform: 'scale(1.012)' }, { transform: 'scale(1)' }],
        { duration: 240, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' }
      );
    }

    dragState = null;
  }

  function handlePointerCancel(event) {
    if (!dragState || event.pointerId !== dragState.pointerId) return;

    const wasDragging = dragState.started;
    cleanupDragVisuals();
    dragState = null;

    if (wasDragging) render();
  }

  /* ----------------------------- 到期提醒 ----------------------------- */

  function maybeShowDueReminder() {
    const todayValue = toDateValue(new Date());
    if (prefs.lastDueReminderDate === todayValue) return;

    const dueTasks = activeTasks().filter(isDueOrOverdue);
    if (dueTasks.length > 0) {
      const overdueCount = dueTasks.filter((task) => getDueInfo(task).tone === 'overdue').length;
      const todayCount = dueTasks.length - overdueCount;

      const parts = [];
      if (todayCount > 0) parts.push(`${todayCount} 项今天截止`);
      if (overdueCount > 0) parts.push(`${overdueCount} 项已逾期`);

      showToast(
        parts.join('，'),
        '查看',
        () => {
          setQuickFilter('due');
          hideToast();
        },
        8000
      );
    }

    prefs.lastDueReminderDate = todayValue;
    savePrefs();
  }

  /* ----------------------------- 事件绑定与启动 ----------------------------- */

  document.querySelectorAll('[data-add]').forEach((button) => {
    button.addEventListener('click', () => openCreateDialog(button.dataset.add));
  });

  searchInput.addEventListener('input', () => {
    filters.query = searchInput.value;
    clearSearchButton.hidden = searchInput.value.length === 0;
    applyFiltersToDom();
    writeUrlState();
  });

  clearSearchButton.addEventListener('click', () => {
    searchInput.value = '';
    filters.query = '';
    clearSearchButton.hidden = true;
    applyFiltersToDom();
    writeUrlState();
    searchInput.focus();
  });

  window.addEventListener('flowday:project-filter-change', (event) => {
    const value = event.detail?.projectId || 'all';
    filters.projectId = value;
    writeUrlState();
    applyFiltersToDom();
  });

  function reconcileProjectFilter() {
    const valid = filters.projectId === 'all'
      || filters.projectId === 'none'
      || Boolean(window.FlowdayProjects?.byId?.(filters.projectId));
    if (!valid) {
      filters.projectId = 'all';
      writeUrlState();
    }
    if (projectFilterInput) projectFilterInput.value = filters.projectId;
  }

  window.addEventListener('flowday:projects-changed', () => {
    reconcileProjectFilter();
    if (!dialog.open) render();
  });

  window.addEventListener('flowday:capture-queue-changed', updatePendingSyncNote);
  window.addEventListener('flowday:conflicts-changed', updatePendingSyncNote);
  window.addEventListener('online', updatePendingSyncNote);
  window.addEventListener('offline', updatePendingSyncNote);
  window.addEventListener('storage', (event) => {
    if (event.key === 'flowday.cloudResetAt' && event.newValue) {
      // Do not blindly replace this tab's local state. A normal sync detects
      // retired/changed IDs, preserves local snapshots in the conflict center,
      // and lets the user choose cloud refresh or "save as new task".
      syncWithCloud().catch(() => {});
      window.FlowdayProjects?.load({ force: true, includeArchived: true }).catch(() => {});
    }
  });

  filterButtons.forEach((button) => {
    button.addEventListener('click', () => setQuickFilter(button.dataset.filter));
  });

  sortSelect.value = prefs.sortMode;
  sortSelect.addEventListener('change', () => {
    prefs.sortMode = sortSelect.value;
    savePrefs();
    sortTasks(prefs.sortMode);
    render();
    writeUrlState();
  });

  dataMenuButton.addEventListener('click', (event) => {
    event.stopPropagation();
    toggleDataMenu();
  });

  dataMenu.addEventListener('click', (event) => {
    const item = event.target.closest('[data-action]');
    if (item) handleDataAction(item.dataset.action);
  });

  document.addEventListener('pointerdown', (event) => {
    if (!event.target.closest('.menu-wrap')) closeDataMenu();
  });

  taskForm.addEventListener('submit', (event) => {
    saveDialogTask(event).catch((error) => {
      window.console.error('save task failed', error);
      showToast('保存失败，请重试；云端笔记内容不会被空内容覆盖。');
    });
  });
  titleInput.addEventListener('input', clearTitleError);

  cancelDialogButton.addEventListener('click', () => requestModalClose(dialog));
  closeDialogButton.addEventListener('click', () => requestModalClose(dialog));

  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    requestModalClose(dialog);
  });

  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) requestModalClose(dialog);
  });

  dialog.addEventListener('close', () => {
    const timer = modalCloseTimers.get(dialog);
    if (timer) window.clearTimeout(timer);
    dialog.classList.remove('is-closing');
    taskForm.reset();
    clearTitleError();

    if (pendingHighlightId) {
      const id = pendingHighlightId;
      pendingHighlightId = null;
      requestAnimationFrame(() => highlightCard(id));
    }
  });

  closeArchiveButton.addEventListener('click', () => requestModalClose(archiveDialog));
  doneArchiveButton.addEventListener('click', () => requestModalClose(archiveDialog));
  restoreAllArchiveButton.addEventListener('click', restoreAllArchivedTasks);

  archiveDialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    requestModalClose(archiveDialog);
  });

  archiveDialog.addEventListener('click', (event) => {
    if (event.target === archiveDialog) requestModalClose(archiveDialog);
  });

  archiveDialog.addEventListener('close', () => {
    const timer = modalCloseTimers.get(archiveDialog);
    if (timer) window.clearTimeout(timer);
    archiveDialog.classList.remove('is-closing');
  });

  window.addEventListener('keydown', (event) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');

    if (
      event.key === '/' &&
      !typing &&
      !dialog.open &&
      !archiveDialog.open
    ) {
      event.preventDefault();
      searchInput.focus();
    }

    if (
      event.key === 'Escape' &&
      toast.classList.contains('is-visible') &&
      !dialog.open &&
      !archiveDialog.open &&
      dataMenu.hidden
    ) {
      hideToast();
    }

    if (
      event.key === '?' &&
      !typing &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey
    ) {
      event.preventDefault();
      toggleShortcutsDialog();
      return;
    }

    const anyDialogOpen = document.querySelector('dialog[open]');
    const activeOutsideCards = document.activeElement !== document.body &&
      !document.activeElement?.closest?.('.task-card');

    if (
      typing ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      anyDialogOpen ||
      activeOutsideCards
    ) {
      return;
    }

    const visibleCards = () => Array.from(document.querySelectorAll('.task-card'))
      .filter((card) => !card.classList.contains('is-filtered-out'));

    if (event.key === 'j' || event.key === 'k') {
      event.preventDefault();
      const cards = visibleCards();
      if (!cards.length) return;
      const currentIndex = cards.findIndex((card) => card === document.activeElement);
      const nextIndex = event.key === 'j'
        ? Math.min(cards.length - 1, currentIndex + 1)
        : Math.max(0, currentIndex <= 0 ? 0 : currentIndex - 1);
      cards[nextIndex]?.focus();
      return;
    }

    const focusedCard = document.activeElement?.closest?.('.task-card');
    if (!focusedCard) return;
    const taskId = focusedCard.dataset.id;

    if (event.key === 'e') {
      event.preventDefault();
      openEditDialog(taskId);
    }

    if (event.key === 'x') {
      event.preventDefault();
      toggleTaskSelection(taskId);
      requestAnimationFrame(() => findCardElement(taskId)?.focus());
    }

    if (['1', '2', '3'].includes(event.key)) {
      event.preventDefault();
      const status = STATUSES[Number(event.key) - 1];
      if (status) moveTaskToStatus(taskId, status);
    }
  });

  /* ----------------------------- 云端同步与首次迁移 ----------------------------- */

  function tasksAreEquivalent(nextTasks) {
    if (nextTasks.length !== tasks.length) return false;
    return nextTasks.every((task, index) => {
      const current = tasks[index];
      return current && task.id === current.id && taskSignature(task) === taskSignature(current);
    });
  }

  async function applyRemoteTasks(remoteTasks) {
    remoteApplying = true;
    const previousById = new Map(tasks.map((task) => [task.id, task]));
    const detailState = new Map();

    const mergedRemoteTasks = (remoteTasks || []).map((remote) => {
      if (!remote || typeof remote !== 'object') return remote;
      const previous = previousById.get(remote.id);
      const summary = remote.summary === true
        || (!Object.prototype.hasOwnProperty.call(remote, 'markdown')
          && !Object.prototype.hasOwnProperty.call(remote, 'checklist'));

      if (!summary) {
        detailState.set(remote.id, true);
        return remote;
      }

      const sameVersion = previous
        && Number(previous.updatedAt || 0) === Number(remote.updatedAt || 0);
      const reuseDetails = previous?.detailsLoaded === true && sameVersion;
      detailState.set(remote.id, reuseDetails);

      return {
        ...remote,
        markdown: reuseDetails ? (previous.markdown || '') : '',
        checklist: reuseDetails ? (previous.checklist || []) : []
      };
    });

    const normalized = mergedRemoteTasks.map(normalizeTask).filter(Boolean);
    for (const task of normalized) {
      task.detailsLoaded = detailState.get(task.id) === true;
    }
    const same = tasksAreEquivalent(normalized);

    tasks = normalized;
    rebuildSyncBaseline();
    writeTasksToLocalStorage();

    if (!same) {
      sortTasks(prefs.sortMode);
      render({ initial: true });
      updateProgress();
      renderArchiveList();
    }

    remoteApplying = false;
    return !same;
  }

  function snapshotTaskForConflict(task) {
    if (!task) return null;
    return {
      ...task,
      tags: Array.isArray(task.tags) ? [...task.tags] : [],
      checklist: Array.isArray(task.checklist) ? task.checklist.map((item) => ({ ...item })) : []
    };
  }

  function reportSyncConflicts(conflicts) {
    if (!Array.isArray(conflicts) || !conflicts.length) return;
    const localById = new Map(tasks.map((task) => [task.id, task]));
    const enriched = conflicts.map((conflict) => ({
      ...conflict,
      localTask: snapshotTaskForConflict(localById.get(conflict.id))
    }));
    window.FlowdayConflictCenter?.report?.(enriched);
    setSyncNote(`${conflicts.length} 个同步冲突待处理`, 'error');
  }

  async function resolveConflictKeepLocal(snapshot) {
    if (!snapshot?.id) throw new Error('缺少本机任务快照。');

    const hadLoadedDetails = snapshot.detailsLoaded === true;
    const restored = normalizeTask({
      ...snapshot,
      // A new client timestamp is required to pass the server stale/delete guard.
      updatedAt: clockNow(),
      archived: Boolean(snapshot.archived),
      // Keep false for lazy-loaded summaries. The sync payload then omits
      // markdown/checklist and the server preserves existing large fields via
      // COALESCE instead of overwriting them with empty values.
      detailsLoaded: hadLoadedDetails
    });
    restored.detailsLoaded = hadLoadedDetails;
    restored.updatedAt = clockNow();

    const index = tasks.findIndex((task) => task.id === restored.id);
    if (index >= 0) tasks[index] = restored;
    else tasks.push(restored);

    persistTasks();
    sortTasks(prefs.sortMode);
    render();

    const result = await syncWithCloud();
    const stillConflicted = Array.isArray(result?.conflicts)
      && result.conflicts.some((conflict) => conflict.id === restored.id);
    if (stillConflicted) {
      const error = new Error('云端仍保留更新版本，请再次选择处理方式。');
      reportSyncConflicts(result.conflicts.filter((conflict) => conflict.id === restored.id));
      throw error;
    }
    return result;
  }

  async function recreateRetiredTask(snapshot) {
    if (!snapshot?.title) throw new Error('本机副本缺少任务标题。');
    const hadLoadedDetails = snapshot.detailsLoaded === true;
    const recreated = normalizeTask({
      ...snapshot,
      id: uid(),
      createdAt: clockNow(),
      updatedAt: clockNow(),
      detailsLoaded: hadLoadedDetails
    });
    recreated.detailsLoaded = hadLoadedDetails;
    tasks.push(recreated);
    persistTasks();
    sortTasks(prefs.sortMode);
    render();
    await syncWithCloud();
    return recreated;
  }

  function getPendingChangeCount() {
    const state = loadSyncState();
    const lastSyncMs = Date.parse(state.lastSyncAt || '');
    const deleteCount = Object.keys(deleteQueue || {}).length;
    if (!Number.isFinite(lastSyncMs)) return deleteCount;

    const editCount = tasks.reduce((count, task) => {
      const updatedAt = Number(task.updatedAt) || 0;
      // Allow clock rounding between the last server response and local writes.
      return count + (updatedAt > lastSyncMs + 2_000 ? 1 : 0);
    }, 0);
    return editCount + deleteCount;
  }

  function updatePendingSyncNote() {
    if (!pendingSyncNote) return;
    const parts = [];
    if (!navigator.onLine) parts.push('当前离线');
    const pendingChanges = cloudReady ? getPendingChangeCount() : 0;
    if (pendingChanges > 0) parts.push(`${pendingChanges} 项编辑/删除待同步`);
    const captureCount = window.FlowdayOfflineQueue?.count?.() || 0;
    if (captureCount > 0) parts.push(`${captureCount} 条捕获待重放`);
    const conflictCount = window.FlowdayConflictCenter?.conflicts?.().length || 0;
    if (conflictCount > 0) parts.push(`${conflictCount} 个冲突待处理`);

    pendingSyncNote.textContent = parts.join(' · ');
    pendingSyncNote.hidden = parts.length === 0;
    pendingSyncNote.dataset.tone = conflictCount ? 'error' : navigator.onLine ? 'pending' : 'warning';
  }

  function scheduleCloudSync(delay = 850) {
    if (!cloudReady) return;
    window.clearTimeout(syncTimer);
    syncTimer = window.setTimeout(() => {
      syncWithCloud().catch((error) => {
        if (error?.message !== 'UNAUTHORIZED') {
          setSyncNote('同步未完成，将在下次修改时重试。', 'error');
        }
      });
    }, delay);
  }

  async function syncWithCloud() {
    if (!cloudReady) return { skipped: true };
    if (syncInFlight) {
      syncQueuedAgain = true;
      return { queued: true };
    }

    if (dialog.open || archiveDialog.open || syncDialog?.open) {
      scheduleCloudSync(1200);
      return { deferred: true };
    }

    syncInFlight = true;
    setSyncNote('正在同步到云端…', 'pending');

    try {
      const liveIds = new Set(tasks.map((task) => task.id));
      Object.keys(deleteQueue).forEach((id) => {
        if (liveIds.has(id)) delete deleteQueue[id];
      });

      const deletedIds = Object.keys(deleteQueue);
      const response = await window.FlowdayAuth.request('/api/tasks/sync', {
        method: 'POST',
        body: JSON.stringify({
          summary: true,
          tasks: tasks.map((task) => {
            const payload = {
              ...task,
              sortIndex: Number(task.sortIndex) || 0
            };
            delete payload.detailsLoaded;
            // Summary tasks have not fetched markdown/checklist yet. Omit the
            // fields so the server preserves stored details instead of treating
            // local empty placeholders as intentional clears.
            if (task.detailsLoaded === false) {
              delete payload.markdown;
              delete payload.checklist;
            }
            return payload;
          }),
          deletedIds
        })
      });

      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data?.error?.message || `同步失败（${response.status}）`);
      }

      const data = await response.json();
      updateServerClock(data.serverTime);

      if (Array.isArray(data.conflicts) && data.conflicts.length) {
        reportSyncConflicts(data.conflicts);
      }

      deleteQueue = {};
      saveDeleteQueue();

      await applyRemoteTasks(data.tasks || []);
      saveSyncState({
        initialDecision: loadSyncState().initialDecision || 'merge',
        lastSyncAt: data.serverTime || new Date().toISOString()
      });

      const time = new Date(data.serverTime || Date.now()).toLocaleTimeString('zh-CN', {
        hour: '2-digit',
        minute: '2-digit'
      });
      setSyncNote(`云端已同步 · ${time}`, 'synced');
      return data;
    } catch (error) {
      if (error?.message === 'UNAUTHORIZED') {
        cloudReady = false;
        throw error;
      }
      setSyncNote(`同步失败：${error.message}`, 'error');
      scheduleCloudSync(15_000);
      throw error;
    } finally {
      syncInFlight = false;
      if (syncQueuedAgain) {
        syncQueuedAgain = false;
        scheduleCloudSync(350);
      }
    }
  }

  const syncDialog = document.querySelector('#syncDialog');
  const syncMigrationSummary = document.querySelector('#syncMigrationSummary');
  const syncMergeButton = document.querySelector('#syncMergeButton');
  const syncReplaceButton = document.querySelector('#syncReplaceButton');

  function openMigrationDialog(localCount, remoteCount) {
    if (!syncDialog) {
      cloudReady = true;
      syncWithCloud().catch(() => {});
      return;
    }

    if (syncMigrationSummary) {
      syncMigrationSummary.textContent =
        `本机有 ${localCount} 项任务，云端有 ${remoteCount} 项。合并会按任务 ID 和更新时间同步；使用云端会先备份本机数据，再以云端为准。`;
    }

    if (!syncDialog.open) syncDialog.showModal();
  }

  async function initializeCloudSync() {
    if (!window.FlowdayAuth?.getUser()) return;

    setSyncNote('正在连接云端…', 'pending');
    rebuildSyncBaseline();

    try {
      const response = await window.FlowdayAuth.request('/api/tasks/sync?summary=1');
      if (!response.ok) throw new Error(`读取云端数据失败（${response.status}）`);
      const data = await response.json();
      updateServerClock(data.serverTime);
      const remoteTasks = data.tasks || [];
      const state = loadSyncState();

      if (!state.initialDecision) {
        pendingRemoteTasks = remoteTasks;

        if (tasks.length > 0 || remoteTasks.length > 0) {
          openMigrationDialog(tasks.length, remoteTasks.length);
          return;
        }
      }

      await applyRemoteTasks(remoteTasks);
      cloudReady = true;
      saveSyncState({ initialDecision: state.initialDecision || 'cloud' });
      setSyncNote('云端数据已加载', 'synced');
    } catch (error) {
      if (error?.message === 'UNAUTHORIZED') return;
      setSyncNote('云端连接失败，当前可继续使用本地缓存。', 'error');
    }
  }

  const detailRequests = new Map();

  function ensureTaskDetail(taskId, { force = false } = {}) {
    const existing = findTask(taskId);
    if (!existing) return Promise.resolve(null);
    if (!force && existing.detailsLoaded === true) return Promise.resolve(existing);
    if (detailRequests.has(taskId)) return detailRequests.get(taskId);

    const request = (async () => {
      const response = await window.FlowdayAuth.request(
        `/api/tasks/detail?id=${encodeURIComponent(taskId)}`
      );
      if (!response.ok) throw new Error(`任务详情加载失败（${response.status}）`);
      const data = await response.json();
      const detail = data.task;
      const task = findTask(taskId);
      if (!task || !detail) return detail || null;

      task.markdown = detail.markdown || '';
      task.checklist = Array.isArray(detail.checklist) ? detail.checklist : [];
      task.detailsLoaded = true;
      writeTasksToLocalStorage();
      syncBaseline.set(task.id, taskSignature(task));
      return task;
    })().finally(() => {
      detailRequests.delete(taskId);
    });

    detailRequests.set(taskId, request);
    return request;
  }

  async function reloadTasksFromCloud() {
    const response = await window.FlowdayAuth.request('/api/tasks/sync?summary=1');
    if (!response.ok) throw new Error(`读取云端数据失败（${response.status}）`);
    const data = await response.json();
    updateServerClock(data.serverTime);
    await applyRemoteTasks(data.tasks || []);
    return data;
  }

  syncMergeButton?.addEventListener('click', async () => {
    cloudReady = true;
    saveSyncState({ initialDecision: 'merge', decidedAt: new Date().toISOString() });
    syncDialog?.close();
    try {
      await syncWithCloud();
      showToast('本机任务已合并到云端');
    } catch {
      // 错误状态已显示在同步说明中，后续修改会自动重试。
    }
  });

  syncReplaceButton?.addEventListener('click', async () => {
    const backup = {
      version: 2,
      savedAt: new Date().toISOString(),
      tasks: cloneTasks(tasks)
    };
    writeJsonStorage('flowday.backup.pre-cloud.v1', backup);

    await applyRemoteTasks(pendingRemoteTasks || []);
    pendingRemoteTasks = null;
    cloudReady = true;
    saveSyncState({ initialDecision: 'replace', decidedAt: new Date().toISOString() });
    syncDialog?.close();
    persistTasks({ skipSync: true });
    setSyncNote('已切换到云端数据，本机旧数据已备份', 'synced');
    showToast('已使用云端数据；旧本地数据已备份');
  });

  syncDialog?.addEventListener('cancel', (event) => {
    event.preventDefault();
  });

  window.addEventListener('online', () => {
    if (cloudReady) scheduleCloudSync(300);
  });

  function createTaskFromCapture(draft) {
    const createdAt = Date.now();
    const status = STATUSES.includes(draft.status) ? draft.status : 'todo';
    const task = normalizeTask({
      id: uid(),
      title: draft.title,
      note: draft.note || '',
      tags: draft.tags || [],
      dueDate: draft.dueDate || null,
      priority: ['low', 'normal', 'high'].includes(draft.priority) ? draft.priority : 'normal',
      status,
      createdAt,
      updatedAt: createdAt,
      completedAt: status === 'done' ? createdAt : null,
      archived: false,
      archivedAt: null,
      source: draft.source || null
    });

    tasks.push(task);
    filters.query = '';
    filters.quick = 'all';
    if (searchInput) {
      searchInput.value = '';
      clearSearchButton.hidden = true;
    }
    persistTasks();
    sortTasks(prefs.sortMode);
    render({ highlightId: task.id });
    return task;
  }

  function moveTaskToStatus(taskId, status) {
    const task = findTask(taskId);
    if (!task || !STATUSES.includes(status)) return null;

    const previousStatus = task.status;
    task.status = status;
    if (previousStatus !== status) {
      task.completedAt = status === 'done' ? Date.now() : null;
      task.updatedAt = clockNow();
    }
    persistTasks();
    sortTasks(prefs.sortMode);
    render({ highlightId: task.id, focusCardId: task.id });
    return task;
  }

  /* ----------------------------- 批量选择与操作 ----------------------------- */

  function updateBulkBar() {
    if (!bulkBar) return;
    if (!bulkMode) {
      bulkBar.hidden = true;
      bulkModeButton?.classList.remove('is-active');
      bulkModeButton?.setAttribute('aria-pressed', 'false');
      return;
    }

    bulkBar.hidden = false;
    if (bulkSelectedCount) bulkSelectedCount.textContent = String(selectedTaskIds.size);
    if (bulkUndoButton) bulkUndoButton.disabled = bulkHistory.length === 0;
    bulkModeButton?.classList.add('is-active');
    bulkModeButton?.setAttribute('aria-pressed', 'true');

    document.querySelectorAll('.task-card').forEach((card) => {
      const checked = selectedTaskIds.has(card.dataset.id);
      card.classList.toggle('is-selected', checked);
      card.classList.toggle('is-bulk-selectable', true);
      const checkbox = card.querySelector('.card-select input');
      if (checkbox && checkbox.checked !== checked) checkbox.checked = checked;
    });
  }

  function setBulkMode(enabled) {
    bulkMode = Boolean(enabled);
    if (!bulkMode) selectedTaskIds.clear();
    document.body.classList.toggle('bulk-mode', bulkMode);
    updateBulkBar();
    render();
  }

  function toggleTaskSelection(taskId, forced) {
    if (!taskId) return;
    const shouldSelect = typeof forced === 'boolean' ? forced : !selectedTaskIds.has(taskId);

    if (shouldSelect) {
      selectedTaskIds.add(taskId);
      if (!bulkMode) {
        bulkMode = true;
        document.body.classList.add('bulk-mode');
        render();
        return;
      }
    } else {
      selectedTaskIds.delete(taskId);
    }

    updateBulkBar();
  }

  function selectedTasks() {
    return Array.from(selectedTaskIds)
      .map(findTask)
      .filter((task) => task && !task.deletedAt && !task.archived);
  }

  function parseBulkTags(value) {
    return [...new Set(
      String(value || '')
        .split(/[\s,#，]+/)
        .map((tag) => tag.trim().replace(/^#/, '').slice(0, 30))
        .filter(Boolean)
    )];
  }

  function applyBulkChanges(changes) {
    const targets = selectedTasks();
    if (!targets.length) {
      showToast('请先选择任务');
      return;
    }

    const now = Date.now();
    const snapshot = targets.map((task) => ({
      id: task.id,
      status: task.status,
      completedAt: task.completedAt ?? null,
      priority: task.priority,
      dueDate: task.dueDate ?? null,
      tags: Array.isArray(task.tags) ? [...task.tags] : [],
      archived: Boolean(task.archived),
      archivedAt: task.archivedAt ?? null
    }));

    targets.forEach((task) => {
      if (changes.status && STATUSES.includes(changes.status)) {
        task.status = changes.status;
        task.completedAt = changes.status === 'done' ? now : null;
      }

      if (changes.priority && ['low', 'normal', 'high'].includes(changes.priority)) {
        task.priority = changes.priority;
      }

      if (Object.prototype.hasOwnProperty.call(changes, 'dueDate')) {
        task.dueDate = changes.dueDate;
      }

      if (Array.isArray(changes.addTags) && changes.addTags.length) {
        task.tags = [...new Set([...(task.tags || []), ...changes.addTags])].slice(0, 30);
      }

      if (changes.archived === true) {
        task.archived = true;
        task.archivedAt = now;
      }

      task.updatedAt = now;
    });

    bulkHistory.push({ changes: { ...changes }, items: snapshot, at: now });
    if (bulkHistory.length > 10) bulkHistory.shift();

    persistTasks();
    sortTasks(prefs.sortMode);
    render();
    renderArchiveList();
    updateBulkBar();
    showToast(
      `已更新 ${targets.length} 项任务`,
      '撤销',
      () => undoLastBulkChange(),
      8000
    );

    if (changes.archived) {
      selectedTaskIds.clear();
      updateBulkBar();
    }
  }

  function undoLastBulkChange() {
    const operation = bulkHistory.pop();
    if (!operation) {
      updateBulkBar();
      return;
    }

    const now = Date.now();
    operation.items.forEach((previous) => {
      const task = findTask(previous.id);
      if (!task) return;
      task.status = previous.status;
      task.completedAt = previous.completedAt;
      task.priority = previous.priority;
      task.dueDate = previous.dueDate;
      task.tags = [...previous.tags];
      task.archived = previous.archived;
      task.archivedAt = previous.archivedAt;
      task.updatedAt = now;
      selectedTaskIds.add(task.id);
    });

    persistTasks();
    sortTasks(prefs.sortMode);
    render();
    renderArchiveList();
    updateBulkBar();
    showToast(`已撤销 ${operation.items.length} 项批量修改`);
  }

  bulkModeButton?.addEventListener('click', () => setBulkMode(!bulkMode));
  document.querySelector('#bulkExitButton')?.addEventListener('click', () => setBulkMode(false));
  document.querySelector('#bulkClearButton')?.addEventListener('click', () => {
    selectedTaskIds.clear();
    updateBulkBar();
  });
  bulkUndoButton?.addEventListener('click', () => undoLastBulkChange());
  document.querySelectorAll('[data-bulk-status]').forEach((button) => {
    button.addEventListener('click', () => applyBulkChanges({ status: button.dataset.bulkStatus }));
  });
  document.querySelector('#bulkApplyButton')?.addEventListener('click', () => {
    applyBulkChanges({
      priority: bulkPriority?.value || undefined,
      dueDate: bulkDueDate?.value || undefined,
      addTags: parseBulkTags(bulkTags?.value)
    });
    if (bulkTags) bulkTags.value = '';
  });
  document.querySelector('#bulkArchiveButton')?.addEventListener('click', () => {
    applyBulkChanges({ archived: true });
  });

  /* ----------------------------- 云端保存视图 ----------------------------- */

  function currentViewConfig() {
    return {
      query: filters.query.trim(),
      quick: filters.quick,
      projectId: filters.projectId === 'all' ? null : filters.projectId,
      sort: prefs.sortMode
    };
  }

  function viewConfigMatches(view) {
    const current = currentViewConfig();
    const config = view.config || {};
    return current.query === (config.query || '') &&
      current.quick === (config.quick || 'all') &&
      (current.projectId || null) === (config.projectId || null) &&
      current.sort === (config.sort || 'manual');
  }

  function renderSavedViews() {
    if (!savedViewsBar) return;
    savedViewsBar.querySelectorAll('.saved-view-chip').forEach((node) => node.remove());
    if (savedViewsEmpty) savedViewsEmpty.hidden = savedViews.length > 0;

    savedViews.forEach((view) => {
      const chip = createElement('span', `saved-view-chip${viewConfigMatches(view) ? ' is-active' : ''}`);
      const applyButton = createElement('button', 'saved-view-apply', view.name);
      applyButton.type = 'button';
      applyButton.title = `应用视图：${view.name}`;
      applyButton.addEventListener('click', () => applyViewConfig(view.config || {}));

      const deleteButton = createElement('button', 'saved-view-delete', '×');
      deleteButton.type = 'button';
      deleteButton.setAttribute('aria-label', `删除视图：${view.name}`);
      deleteButton.addEventListener('click', async () => {
        if (!window.confirm(`删除保存的视图“${view.name}”？`)) return;
        const response = await window.FlowdayAuth.request(`/api/views/${view.id}`, { method: 'DELETE' });
        if (response.ok) {
          savedViews = savedViews.filter((item) => item.id !== view.id);
          renderSavedViews();
          showToast('视图已删除');
        }
      });

      chip.append(applyButton, deleteButton);
      savedViewsBar.append(chip);
    });
  }

  async function loadSavedViews() {
    try {
      const response = await window.FlowdayAuth.request('/api/views');
      if (!response.ok) throw new Error('VIEWS_LOAD_FAILED');
      const data = await response.json();
      savedViews = Array.isArray(data.views) ? data.views : [];
      renderSavedViews();
    } catch {
      if (savedViewsEmpty) savedViewsEmpty.textContent = '视图暂不可用';
    }
  }

  function askViewName(suggested = '') {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        resolve(value);
        if (dialog.open) dialog.close();
      };
      const dialog = document.createElement('dialog');
      dialog.className = 'task-dialog view-name-dialog';
      dialog.innerHTML = `
        <form class="dialog-panel view-name-panel" method="dialog">
          <div class="dialog-top">
            <p class="dialog-eyebrow">SAVED VIEW</p>
            <button class="icon-btn view-name-close" type="button" aria-label="关闭">×</button>
          </div>
          <h2>保存当前视图</h2>
          <p class="view-name-hint">会保存搜索词、快捷筛选和排序方式，可在其他浏览器中使用。</p>
          <label class="field">
            <span>视图名称</span>
            <input class="text-input" id="viewNameInput" maxlength="80" placeholder="例如：今天要处理的高优先级" required>
          </label>
          <div class="dialog-actions">
            <button class="btn btn-quiet" type="button" data-close>取消</button>
            <button class="btn btn-primary" type="submit">保存视图</button>
          </div>
        </form>`;
      document.body.append(dialog);
      const input = dialog.querySelector('#viewNameInput');
      input.value = suggested;
      dialog.querySelector('.view-name-close').addEventListener('click', () => finish(''));
      dialog.querySelector('[data-close]').addEventListener('click', () => finish(''));
      dialog.addEventListener('click', (event) => {
        if (event.target === dialog) finish('');
      });
      dialog.querySelector('form').addEventListener('submit', (event) => {
        event.preventDefault();
        finish(input.value.trim());
      });
      dialog.addEventListener('close', () => {
        if (!settled) {
          settled = true;
          resolve('');
        }
        dialog.remove();
      }, { once: true });
      dialog.showModal();
      input.focus();
      input.select();
    });
  }

  saveViewButton?.addEventListener('click', async () => {
    const suggested = filters.query
      ? `搜索：${filters.query.slice(0, 24)}`
      : filters.quick === 'due' ? '到期任务'
      : filters.quick === 'high' ? '高优先级'
      : prefs.sortMode === 'manual' ? '全部任务' : `${sortSelect?.selectedOptions[0]?.textContent || '自定义'}视图`;
    const name = await askViewName(suggested);
    if (!name) return;

    const config = currentViewConfig();
    const response = await window.FlowdayAuth.request('/api/views', {
      method: 'POST',
      body: JSON.stringify({ name, config })
    });

    if (response.ok) {
      const data = await response.json();
      savedViews.push(data.view);
      renderSavedViews();
      showToast('视图已保存');
    } else {
      showToast('视图保存失败，请稍后重试');
    }
  });

  window.addEventListener('popstate', () => {
    readUrlState();
    sortTasks(prefs.sortMode);
    render();
  });

  function toggleShortcutsDialog(force) {
    if (!keyboardHelpDialog) return;
    const shouldOpen = typeof force === 'boolean' ? force : !keyboardHelpDialog.open;
    if (shouldOpen && !keyboardHelpDialog.open) keyboardHelpDialog.showModal();
    if (!shouldOpen && keyboardHelpDialog.open) keyboardHelpDialog.close();
  }

  keyboardHelpButton?.addEventListener('click', () => toggleShortcutsDialog(true));
  closeShortcutsButton?.addEventListener('click', () => toggleShortcutsDialog(false));
  keyboardHelpDialog?.addEventListener('click', (event) => {
    if (event.target === keyboardHelpDialog) toggleShortcutsDialog(false);
  });

  window.FlowdayBoard = {
    syncNow: () => syncWithCloud(),
    getSyncState: () => ({
      cloudReady,
      syncInFlight,
      online: navigator.onLine,
      deleteQueueSize: Object.keys(deleteQueue).length,
      pendingChanges: getPendingChangeCount(),
      captureQueueSize: window.FlowdayOfflineQueue?.count?.() || 0,
      conflicts: window.FlowdayConflictCenter?.conflicts?.().length || 0
    })
  };

  window.FlowdayBoardActions = {
    resolveConflictKeepLocal,
    recreateRetiredTask,
    createTask: createTaskFromCapture,
    moveTask: moveTaskToStatus,
    openCreate: openCreateDialog,
    openEdit: openEditDialog,
    ensureTaskDetail,
    reloadTasksFromCloud,
    getTasks: () => cloneTasks(tasks.filter((task) => !task.deletedAt)),
    focusSearch(query = '') {
      if (!searchInput) return;
      searchInput.focus();
      searchInput.value = query;
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    },
    setQuickFilter(filter) {
      const button = document.querySelector(`[data-filter="${filter}"]`);
      button?.click();
    },
    runDataAction(action) {
      const button = document.querySelector(`[data-action="${action}"]`);
      if (!button) return false;
      button.click();
      return true;
    },
    setSortMode(mode) {
      if (!sortSelect || ![...sortSelect.options].some((option) => option.value === mode)) return;
      sortSelect.value = mode;
      sortSelect.dispatchEvent(new Event('change', { bubbles: true }));
    }
  };

  let boardInitialized = false;

  function initializeFlowdayBoard() {
    if (boardInitialized) return;
    boardInitialized = true;

    buildSegments();
    renderDate();
    tasks = loadTasks();
    readUrlState();

    if (!storageAvailable) showStorageWarning();

    if (window.localStorage.getItem(STORAGE_KEY) === null) {
      persistTasks();
    }

    sortTasks(prefs.sortMode);
    rebuildSyncBaseline();
    render({ initial: true });
    maybeShowDueReminder();
    window.dispatchEvent(new CustomEvent('flowday:board-ready'));
    loadSavedViews().catch(() => {});
    window.FlowdayProjects?.load({ includeArchived: true })
      .then(() => {
        reconcileProjectFilter();
        applyFiltersToDom();
      })
      .catch(() => {});
    initializeCloudSync().catch(() => {});
  }

  window.initializeFlowdayBoard = initializeFlowdayBoard;
  window.addEventListener('flowday:authenticated', initializeFlowdayBoard, { once: true });

  if (window.FlowdayAuth?.getUser()) {
    initializeFlowdayBoard();
  }
})();
