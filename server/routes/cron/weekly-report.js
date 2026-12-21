import { requireCronSecret } from '../../../lib/auth.js';
import { sendJson, sendError, asyncHandler } from '../../../lib/http.js';
import { getOwnerUserId } from '../../../lib/github.js';
import { shanghaiDate, parseDateParam, weekBounds } from '../../../lib/day.js';
import {
  generatePeriodReport,
  upsertGeneratedPeriodReport,
  normalizePeriodReport
} from '../../../lib/report-generator.js';
import { recordSyncFailure } from '../../../lib/delivery-sync.js';
import { withTransaction } from '../../../lib/db.js';
import { dispatchEventNotifications } from '../../../lib/notifications.js';

export default asyncHandler(async function cronWeeklyReport(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET 或 POST 请求。');
  }

  if (!requireCronSecret(req)) {
    return sendError(res, 401, 'UNAUTHORIZED_CRON', '无效或缺失的 Cron Secret。');
  }

  const url = new URL(req.url, 'http://localhost');
  const anchorDate = parseDateParam(url.searchParams.get('date') || shanghaiDate());
  const bounds = weekBounds(anchorDate);

  try {
    const userId = await getOwnerUserId();
    if (!userId) return sendError(res, 404, 'OWNER_NOT_FOUND', '尚未初始化 Owner 用户。');

    const generated = await generatePeriodReport(userId, {
      period: 'week',
      date: bounds.startDate
    });
    const { report, preserved } = await upsertGeneratedPeriodReport(
      userId,
      'week',
      bounds.startDate,
      bounds.endDate,
      generated
    );

    const appUrl = process.env.APP_URL
      || (process.env.VERCEL_PROJECT_PRODUCTION_URL
        ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
        : 'https://flowday-workbench.vercel.app');
    const facts = generated.data || {};
    const summaryLines = [
      `周期 ${bounds.startDate} ~ ${bounds.endDate}`,
      `完成任务 ${facts.completedTasks || 0} 项`,
      `工时 ${Math.round((facts.totalMinutes || 0) / 6) / 10} 小时`,
      `PR ${facts.pullRequests || 0} · Issue ${facts.issues || 0} · CI ${facts.checks || 0} · 部署 ${facts.deployments || 0}`,
      `查看周报：${appUrl}/?report=${bounds.startDate}&period=week`
    ];

    let push = null;
    try {
      push = await withTransaction((client) =>
        dispatchEventNotifications(client, {
          userId,
          eventType: 'report.weekly',
          title: `Flowday 周报已生成 · ${bounds.startDate}`,
          body: summaryLines.join('\n'),
          dedupeKey: `weekly-report:${userId}:${bounds.startDate}`,
          payload: {
            period: 'week',
            periodStart: bounds.startDate,
            reportUrl: `/?report=${bounds.startDate}&period=week`
          },
          includeInApp: false
        })
      );
    } catch (pushError) {
      push = { error: pushError.message };
    }

    return sendJson(res, 200, {
      ok: true,
      periodStart: bounds.startDate,
      periodEnd: bounds.endDate,
      preservedEdited: preserved,
      edited: report.edited,
      push: push ? { channels: push.total, delivered: push.delivered, failed: push.failed } : null,
      report: normalizePeriodReport(report)
    });
  } catch (error) {
    await recordSyncFailure('weekly-report', error).catch(() => {});
    return sendError(res, 500, 'WEEKLY_REPORT_FAILED', error.message || '周报生成失败。');
  }
});
