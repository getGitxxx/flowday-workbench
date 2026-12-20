import { requireUser } from '../../../lib/auth.js';
import { sendJson, sendError, readJsonBody, asyncHandler } from '../../../lib/http.js';
import { query } from '../../../lib/db.js';
import { parseDateParam } from '../../../lib/day.js';
import {
  generateDailyReport,
  normalizeReport,
  upsertGeneratedReport
} from '../../../lib/report-generator.js';

export default asyncHandler(async function dailyReportRoute(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;

  const url = new URL(req.url, 'http://localhost');
  const queryDate = parseDateParam(url.searchParams.get('date'));

  if (req.method === 'GET') {
    const result = await query(
      `SELECT * FROM daily_reports WHERE user_id=$1 AND report_date=$2::date`,
      [user.id, queryDate]
    );
    return sendJson(res, 200, { report: normalizeReport(result.rows[0] || null) });
  }

  if (req.method === 'POST') {
    const body = await readJsonBody(req, { limitBytes: 256_000 });
    const action = body.action === 'save' ? 'save' : 'generate';
    const date = parseDateParam(body.date || queryDate);

    if (action === 'save') {
      const contentMd = String(body.contentMd || '').slice(0, 100_000);
      if (!contentMd.trim()) return sendError(res, 400, 'CONTENT_REQUIRED', '日报内容不能为空。');

      const result = await query(
        `INSERT INTO daily_reports (user_id, report_date, content_md, generated_data, edited)
         VALUES ($1,$2::date,$3,'{}'::jsonb,true)
         ON CONFLICT (user_id, report_date) DO UPDATE SET
           content_md=EXCLUDED.content_md,
           edited=true,
           updated_at=now()
         RETURNING *`,
        [user.id, date, contentMd]
      );
      return sendJson(res, 200, { report: normalizeReport(result.rows[0]) });
    }

    const existing = await query(
      `SELECT edited FROM daily_reports WHERE user_id=$1 AND report_date=$2::date`,
      [user.id, date]
    );
    const force = Boolean(body.force);
    if (existing.rows[0]?.edited && !force) {
      return sendError(res, 409, 'REPORT_EDITED', '日报已被手动编辑；如需覆盖请显式确认重新生成。');
    }

    const generated = await generateDailyReport(user.id, date);
    const { report, preserved } = await upsertGeneratedReport(user.id, date, generated, { force });
    return sendJson(res, 200, {
      report: normalizeReport(report),
      generated: generated.data,
      preserved
    });
  }

  res.setHeader('Allow', 'GET, POST');
  return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET、POST 请求。');
});
