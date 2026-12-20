const WEEKDAYS = {
  sunday: 0, sun: 0, 周日: 0, 星期日: 0, 周天: 0,
  monday: 1, mon: 1, 周一: 1, 星期一: 1,
  tuesday: 2, tue: 2, 周二: 2, 星期二: 2,
  wednesday: 3, wed: 3, 周三: 3, 星期三: 3,
  thursday: 4, thu: 4, 周四: 4, 星期四: 4,
  friday: 5, fri: 5, 周五: 5, 星期五: 5,
  saturday: 6, sat: 6, 周六: 6, 星期六: 6
};

function toDateValue(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function startOfDay(date) {
  const next = new Date(date);
  next.setHours(0, 0, 0, 0);
  return next;
}

function resolveDate(value, today = new Date()) {
  const text = String(value || '').trim().toLowerCase();
  if (!text) return null;

  if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(text)) {
    const [year, month, day] = text.split('-').map(Number);
    const date = new Date(year, month - 1, day);
    return toDateValue(date);
  }

  const shortDate = text.match(/^(\d{1,2})[/-](\d{1,2})$/);
  if (shortDate) {
    const year = today.getFullYear();
    const month = Number(shortDate[1]) - 1;
    const day = Number(shortDate[2]);
    return toDateValue(new Date(year, month, day));
  }

  const base = startOfDay(today);

  if (text === 'today' || text === '今天' || text === '今日') {
    return toDateValue(base);
  }
  if (text === 'tomorrow' || text === '明天' || text === '明日') {
    base.setDate(base.getDate() + 1);
    return toDateValue(base);
  }
  if (text === 'yesterday' || text === '昨天' || text === '昨日') {
    base.setDate(base.getDate() - 1);
    return toDateValue(base);
  }
  if (text === 'next-week' || text === '下周') {
    base.setDate(base.getDate() + 7);
    return toDateValue(base);
  }

  const weekday = WEEKDAYS[text];
  if (weekday !== undefined) {
    const current = base.getDay();
    let delta = (weekday - current + 7) % 7;
    if (delta === 0) delta = 7;
    base.setDate(base.getDate() + delta);
    return toDateValue(base);
  }

  const cnDate = text.match(/^(\d{1,2})月(\d{1,2})[日号]?$/);
  if (cnDate) {
    const date = new Date(today.getFullYear(), Number(cnDate[1]) - 1, Number(cnDate[2]));
    return toDateValue(date);
  }

  return null;
}

export function parseQuickInput(input, options = {}) {
  const today = options.today || new Date();
  const raw = String(input || '').trim();
  const tokens = [];
  const tags = [];
  let priority = null;
  let dueDate = null;
  let status = null;
  let repo = null;
  let prNumber = null;
  let issueNumber = null;

  if (!raw) {
    return { title: '', note: '', tags, priority, dueDate, status, repo, prNumber, issueNumber, raw, tokens };
  }

  const patterns = [
    {
      name: 'priority',
      regex: /(?:^|\s)(?:!([a-z]+|高|中|低)|p:(high|normal|low|高|中|低)|priority:(high|normal|low))/gi,
      apply(match) {
        const value = (match[1] || match[2] || match[3] || '').toLowerCase();
        if (['high', '高', 'h', 'p0', 'p1'].includes(value)) priority = 'high';
        else if (['low', '低', 'l'].includes(value)) priority = 'low';
        else priority = 'normal';
        tokens.push({ type: 'priority', value: priority, label: { high: '高优先级', normal: '中优先级', low: '低优先级' }[priority] });
      }
    },
    {
      name: 'due',
      regex: /(?:^|\s)(?:due|截止|到期|dd):("[^"]+"|'[^']+'|\S+)/gi,
      apply(match) {
        const value = match[1].replace(/^['"]|['"]$/g, '');
        const resolved = resolveDate(value, today);
        if (resolved) {
          dueDate = resolved;
          tokens.push({ type: 'due', value: resolved, label: `截止 ${resolved}` });
        } else {
          return false;
        }
      }
    },
    {
      name: 'issue-number',
      regex: /(?:^|\s)#(\d{1,8})(?=\s|$)/g,
      apply(match) {
        issueNumber = Number(match[1]);
        tokens.push({ type: 'issue', value: issueNumber, label: `Issue #${issueNumber}` });
      }
    },
    {
      name: 'tag',
      regex: /(?:^|\s)#(?=[\p{L}\p{N}_-]*[\p{L}])([\p{L}\p{N}_-]{1,20})/gu,
      apply(match) {
        const tag = match[1];
        if (!tags.some((item) => item.toLowerCase() === tag.toLowerCase())) tags.push(tag);
        tokens.push({ type: 'tag', value: tag, label: `#${tag}` });
      }
    },
    {
      name: 'repo',
      regex: /(?:^|\s)@([\w.-]+\/[\w.-]+|[\w.-]+)/g,
      apply(match) {
        repo = match[1];
        tokens.push({ type: 'repo', value: repo, label: `@${repo}` });
      }
    },
    {
      name: 'pr',
      regex: /(?:^|\s)(?:pr|pull|#!)\s*[:#]?\s*(\d{1,8})/gi,
      apply(match) {
        prNumber = Number(match[1]);
        tokens.push({ type: 'pr', value: prNumber, label: `PR #${prNumber}` });
      }
    },
    {
      name: 'issue',
      regex: /(?:^|\s)issue:?\s*#?(\d{1,8})/gi,
      apply(match) {
        issueNumber = Number(match[1]);
        tokens.push({ type: 'issue', value: issueNumber, label: `Issue #${issueNumber}` });
      }
    },
    {
      name: 'status',
      regex: /(?:^|\s)(?:status|state|状态|列):(todo|doing|done|待办|进行中|已完成)/gi,
      apply(match) {
        const value = match[1].toLowerCase();
        status = {
          todo: 'todo',
          待办: 'todo',
          doing: 'doing',
          进行中: 'doing',
          done: 'done',
          已完成: 'done'
        }[value] || null;
        if (status) tokens.push({ type: 'status', value: status, label: { todo: '待办', doing: '进行中', done: '已完成' }[status] });
      }
    }
  ];

  let working = ` ${raw} `;
  for (const pattern of patterns) {
    working = working.replace(pattern.regex, (...args) => {
      const match = args.slice(0, -2);
      const full = args[0];
      const before = tokens.length;
      pattern.apply(match);
      if (tokens.length === before) {
        // apply can reject a value; keep it in text by returning original.
        return full;
      }
      return ' ';
    });
  }

  let title = working
    .replace(/\s{2,}/g, ' ')
    .trim()
    .replace(/\s+([,.;:!?，。；：！？])/g, '$1')
    .slice(0, 120);

  if (!title) title = raw;

  return {
    title,
    note: '',
    tags,
    priority: priority || 'normal',
    dueDate,
    status: status || 'todo',
    repo,
    prNumber,
    issueNumber,
    raw,
    tokens
  };
}
