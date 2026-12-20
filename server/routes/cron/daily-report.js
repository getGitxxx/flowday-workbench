import { requireCronSecret } from '../../../lib/auth.js';
import { sendJson, sendError, asyncHandler } from '../../../lib/http.js';
import { getOwnerUserId } from '../../../lib/github.js';
import { shanghaiDate, parseDateParam } from '../../../lib/day.js';
import { generateDailyReport, upsertGeneratedReport, normalizeReport } from '../../../lib/report-generator.js';
import { recordSyncFailure } from '../../../lib/delivery-sync.js';
import { applyRetentionPolicies } from '../../../lib/retention.js';

export default asyncHandler(async function cronDailyReport(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET 或 POST 请求。');
  }

  if (!requireCronSecret(req)) {
    return sendError(res, 401, 'UNAUTHORIZED_CRON', '无效或缺失的 Cron Secret。');
  }

  const url = new URL(req.url, 'http://localhost');
  const date = parseDateParam(url.searchParams.get('date') || shanghaiDate());

  try {
    const userId = await getOwnerUserId();
    if (!userId) return sendError(res, 404, 'OWNER_NOT_FOUND', '尚未初始化 Owner 用户。');

    const generated = await generateDailyReport(userId, date);
    const { report, preserved } = await upsertGeneratedReport(userId, date, generated);

    let retention = null;
    try {
      retention = await applyRetentionPolicies();
    } catch (retentionError) {
      retention = { error: retentionError.message };
    }

    return sendJson(res, 200, {
      ok: true,
      date,
      preservedEdited: preserved,
      edited: report.edited,
      retention,
      report: normalizeReport(report)
    });
  } catch (error) {
    await recordSyncFailure('daily-report', error).catch(() => {});
    return sendError(res, 500, 'DAILY_REPORT_FAILED', error.message || '日报生成失败。');
  }
});
