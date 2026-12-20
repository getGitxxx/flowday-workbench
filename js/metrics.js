(() => {
  'use strict';

  const state = { range: 30, data: null, drillType: 'completed', drillRows: null };
  let dialog;
  let body;

  const CARDS = [
    { key: 'completedTasks', drill: 'completed', label: '完成任务', hint: '按 completed_at 落在周期内', format: (v) => String(v) },
    { key: 'loggedMinutes', drill: 'time', label: '记录工时', hint: '计时器与手工工时合计', format: (v, d) => d.metrics.loggedTimeLabel },
    { key: 'pullRequests', drill: 'pullRequests', label: '活跃 PR', hint: '周期内更新的 Pull Request', format: (v) => String(v) },
    { key: 'deployments', drill: 'deployments', label: '部署记录', hint: 'Vercel deployment 创建时间', format: (v) => String(v) },
    { key: 'checksTotal', drill: 'checks', label: 'CI 检查', hint: (v, d) => d.metrics.checkSuccessRate === null ? '暂无完成的检查' : `${d.metrics.checkSuccessRate}% 成功 · GitHub Checks`, format: (v) => String(v) },
    { key: 'avgCycleHours', drill: 'completed', label: '平均交付周期', hint: '完成时间 - 创建时间（小时）', format: (v) => `${v}h` }
  ];

  function escapeHtml(value) {
    return String(value ?? '')
      .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
  }

  async function request(path) {
    const response = await fetch(path, { credentials: 'same-origin' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data?.error?.message || `请求失败（${response.status}）`);
    return data;
  }

  function buildDialog() {
    dialog = document.createElement('dialog');
    dialog.className = 'daily-dialog metrics-dialog';
    dialog.id = 'metricsDialog';
    dialog.innerHTML = `
      <div class="daily-shell">
        <header class="daily-header">
          <div>
            <span class="daily-kicker">METRICS · DRILLDOWN</span>
            <h2>个人效能指标</h2>
          </div>
          <button type="button" class="daily-close" id="metricsClose" aria-label="关闭">×</button>
        </header>
        <div class="daily-datebar">
          <div class="daily-tabs" id="rangeTabs">
            <button type="button" class="daily-tab" data-range="7">7 天</button>
            <button type="button" class="daily-tab active" data-range="30">30 天</button>
            <button type="button" class="daily-tab" data-range="90">90 天</button>
          </div>
        </div>
        <p class="daily-message" id="metricsMessage" aria-live="polite"></p>
        <div class="daily-body" id="metricsBody"></div>
        <footer class="daily-footer">口径按 Asia/Shanghai 日界；仅统计当前 Owner 的任务、工时、GitHub 与 Vercel 数据，不做员工行为监控。</footer>
      </div>`;
    document.body.append(dialog);
    body = dialog.querySelector('#metricsBody');
    dialog.querySelector('#metricsClose').addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
    dialog.querySelector('#rangeTabs').addEventListener('click', (event) => {
      const tab = event.target.closest('[data-range]');
      if (!tab) return;
      state.range = Number(tab.dataset.range);
      dialog.querySelectorAll('[data-range]').forEach((el) => el.classList.toggle('active', el === tab));
      load();
    });
  }

  function chartSvg(trend) {
    const width = 760;
    const height = 230;
    const pad = { top: 20, right: 16, bottom: 34, left: 34 };
    const innerW = width - pad.left - pad.right;
    const innerH = height - pad.top - pad.bottom;
    const maxCompleted = Math.max(1, ...trend.map((d) => d.completed));
    const maxMinutes = Math.max(60, ...trend.map((d) => d.minutes));
    const barWidth = Math.max(3, innerW / trend.length * 0.48);
    const step = innerW / trend.length;

    const bars = trend.map((d, i) => {
      const h = (d.completed / maxCompleted) * innerH;
      const x = pad.left + i * step + step * 0.24;
      const y = pad.top + innerH - h;
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barWidth.toFixed(1)}" height="${h.toFixed(1)}" rx="3" class="chart-bar">
        <title>${d.date}：完成 ${d.completed}，工时 ${Math.round(d.minutes / 60 * 10) / 10}h，部署 ${d.deployments}</title>
      </rect>`;
    }).join('');

    const points = trend.map((d, i) => {
      const x = pad.left + i * step + step / 2;
      const y = pad.top + innerH - (d.minutes / maxMinutes) * innerH;
      return `${i === 0 ? `<path class="chart-line" d="M` : 'L'}${x.toFixed(1)},${y.toFixed(1)} `;
    }).join('');

    const dots = trend.map((d, i) => {
      if (!d.minutes) return '';
      const x = pad.left + i * step + step / 2;
      const y = pad.top + innerH - (d.minutes / maxMinutes) * innerH;
      return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="2.6" class="chart-dot"><title>${d.date} 工时 ${d.minutes}m</title></circle>`;
    }).join('');

    const labelEvery = Math.ceil(trend.length / 8);
    const labels = trend.map((d, i) => {
      const isTick = i % labelEvery === 0 && i < trend.length - 2;
      const isLast = i === trend.length - 1;
      if (!isTick && !isLast) return '';
      const x = pad.left + i * step + step / 2;
      const anchor = isLast ? 'end' : 'middle';
      return `<text x="${x}" y="${height - 10}" text-anchor="${anchor}" class="chart-label">${d.date.slice(5)}</text>`;
    }).join('');

    return `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="每日完成任务柱状图与工时趋势线" class="chart-svg">
      <line x1="${pad.left}" y1="${pad.top + innerH}" x2="${width - pad.right}" y2="${pad.top + innerH}" class="chart-axis"/>
      <line x1="${pad.left}" y1="${pad.top}" x2="${pad.left}" y2="${pad.top + innerH}" class="chart-axis"/>
      ${[0, .5, 1].map((p) => {
        const y = pad.top + innerH * (1 - p);
        return `<line x1="${pad.left}" y1="${y}" x2="${width - pad.right}" y2="${y}" class="chart-grid"/>
          <text x="${pad.left - 7}" y="${y + 3}" text-anchor="end" class="chart-label">${Math.round(maxCompleted * p)}</text>`;
      }).join('')}
      ${bars}
      <path d="${points}" class="chart-line-path" fill="none"/>
      ${dots}
      ${labels}
    </svg>
    <div class="chart-legend"><span><i class="legend-bar"></i>完成任务</span><span><i class="legend-line"></i>工时趋势（右口径，分钟缩放）</span></div>`;
  }

  function render() {
    if (!state.data) return;
    const { metrics, trend, range } = state.data;
    const hasAnyData = metrics.completedTasks || metrics.loggedMinutes || metrics.pullRequests ||
      metrics.deployments || metrics.checksTotal || metrics.createdTasks;

    body.innerHTML = `
      ${hasAnyData ? '' : `
        <div class="metrics-empty">
          <strong>这个周期还没有可聚合记录</strong>
          <p>可以先记录一条工时、创建任务，或打开日报生成事实汇总。连接 GitHub/Vercel 后，PR、CI 和部署会自动进入指标。</p>
          <div><button type="button" class="primary" id="emptyCreate">新建任务</button><button type="button" id="emptyReport">打开日报</button></div>
        </div>`}
      <section class="metrics-cards">
        ${CARDS.map((card) => `
          <button type="button" class="metric-card" data-drill="${card.drill}">
            <span class="metric-label">${card.label}</span>
            <strong>${card.format(metrics[card.key], state.data)}</strong>
            <small>${typeof card.hint === 'function' ? card.hint(metrics[card.key], state.data) : card.hint}</small>
          </button>`).join('')}
      </section>
      <section class="chart-card card-soft">
        <div class="section-head"><h3>每日趋势</h3><span>${range.startDate} → ${range.endDate}</span></div>
        ${chartSvg(trend)}
      </section>
      <section class="drill-card card-soft">
        <div class="section-head">
          <h3 id="drillTitle">构成记录</h3>
          <button type="button" id="drillRefresh">重新下钻</button>
        </div>
        <div id="drillList"><p class="drill-hint">点击上方指标卡查看记录和来源链接。</p></div>
      </section>
      <section class="metric-definitions card-soft">
        <h3>指标口径</h3>
        <ul>
          <li><b>完成任务</b>：未删除且 <code>completed_at</code> 落在日期范围内；创建任务按 <code>created_at</code>。</li>
          <li><b>工时</b>：<code>time_entries.duration_minutes</code>，仅统计已结束计时器或手工记录。</li>
          <li><b>PR / CI / 部署</b>：分别按 GitHub 对象更新时间、Check 完成时间、Vercel deployment 创建时间。</li>
          <li><b>平均交付周期</b>：范围内完成任务的 <code>completed_at - created_at</code> 平均值，包含历史创建的任务。</li>
          <li>所有时间按 Asia/Shanghai 自然日；指标快照写入 <code>metric_snapshots</code> 供后续对比。</li>
        </ul>
      </section>`;

    body.querySelectorAll('.metric-card').forEach((card) => {
      card.addEventListener('click', () => loadDrill(card.dataset.drill));
    });
    body.querySelector('#drillRefresh').addEventListener('click', () => loadDrill(state.drillType));
    body.querySelector('#emptyCreate')?.addEventListener('click', () => {
      dialog.close();
      window.FlowdayBoardActions?.openCreate?.();
    });
    body.querySelector('#emptyReport')?.addEventListener('click', () => {
      dialog.close();
      window.FlowdayDaily?.open?.('report');
    });

    loadDrill(state.drillType || 'completed', true);
  }

  const DRILL_LABELS = {
    completed: '完成任务',
    time: '工时记录',
    pullRequests: 'Pull Requests',
    deployments: '部署记录',
    checks: 'CI Checks'
  };

  async function loadDrill(type, useCached = false) {
    state.drillType = type;
    const title = body.querySelector('#drillTitle');
    const list = body.querySelector('#drillList');
    if (title) title.textContent = `${DRILL_LABELS[type] || '明细'} · 加载中`;

    let rows = [];
    if (useCached && state.data?.drilldown?.[type]) {
      rows = state.data.drilldown[type];
    } else {
      try {
        const data = await request(`/api/metrics/drill?type=${encodeURIComponent(type)}&range=${state.range}`);
        rows = (data.rows || []).map((row) => normalizeDrillRow(row, type));
      } catch (error) {
        if (list) list.innerHTML = `<p class="drill-error">${escapeHtml(error.message)}</p>`;
        return;
      }
    }

    state.drillRows = rows;
    if (title) title.textContent = `${DRILL_LABELS[type] || '明细'} · ${rows.length} 条（最多显示 50 条）`;
    if (!list) return;

    if (!rows.length) {
      list.innerHTML = `<div class="drill-empty">这个周期没有${DRILL_LABELS[type] || '相关'}记录。切换 7/30/90 天或先创建相关数据。</div>`;
      return;
    }

    list.innerHTML = `<ul class="drill-list">${rows.map((row) => `
      <li>
        <div>
          <strong>${escapeHtml(row.title)}</strong>
          <span>${escapeHtml(row.meta || row.occurredAt || '')}</span>
        </div>
        ${row.url ? `<a href="${escapeHtml(row.url)}" ${row.internal ? '' : 'target="_blank" rel="noopener noreferrer"'}>${row.internal ? '打开任务 ↗' : '来源 ↗'}</a>` : '<span class="no-link">无链接</span>'}
      </li>`).join('')}</ul>`;
  }

  function normalizeDrillRow(row, type) {
    if (type === 'completed') {
      return {
        title: row.title,
        meta: new Date(row.occurred_at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }),
        url: taskUrl(row.id),
        internal: true
      };
    }
    if (type === 'time') {
      return {
        title: row.title,
        meta: `${row.value} 分钟${row.note ? ` · ${row.note}` : ''}`,
        url: taskUrl(row.task_id),
        internal: true
      };
    }
    if (type === 'pullRequests') {
      return { title: `#${row.number} ${row.title}`, meta: `${row.repo_full_name} · ${row.state}`, url: row.url };
    }
    if (type === 'deployments') {
      return {
        title: `${row.environment} · ${row.state}${row.commit_sha ? ` · ${row.commit_sha.slice(0, 7)}` : ''}`,
        meta: new Date(row.occurred_at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }),
        url: row.url
      };
    }
    return { title: `${row.title} · ${row.conclusion || ''}`, meta: row.url, url: row.url };
  }

  function taskUrl(id) {
    return `${location.origin}/?task=${encodeURIComponent(id)}`;
  }

  async function load() {
    const message = dialog.querySelector('#metricsMessage');
    message.dataset.tone = 'muted';
    message.textContent = '正在聚合指标…';
    try {
      state.data = await request(`/api/metrics?range=${state.range}`);
      render();
      message.textContent = `已按 ${state.data.range.startDate} 至 ${state.data.range.endDate} 聚合`;
    } catch (error) {
      message.dataset.tone = 'error';
      message.textContent = error.message;
    }
  }

  function openMetrics() {
    if (!dialog) buildDialog();
    if (!dialog.open) dialog.showModal();
    load();
  }

  function init() {
    document.querySelector('#metricsButton')?.addEventListener('click', openMetrics);
    window.FlowdayMetrics = { open: openMetrics };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
