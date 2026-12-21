import { requireUser } from '../../../lib/auth.js';
import { sendJson, sendError, readJsonBody, asyncHandler } from '../../../lib/http.js';
import { query } from '../../../lib/db.js';
import { parseDateParam, periodBounds } from '../../../lib/day.js';
import {
  generatePeriodReport,
  normalizePeriodReport,
  upsertGeneratedPeriodReport
} from '../../../lib/report-generator.js';

const PERIODS = new Set(['week', 'month']);

export default asyncHandler(async function periodReportRoute(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;

  const url = new URL(req.url, 'http://localhost');
  const period = PERIODS.has(url.searchParams.get('period')) ? url.searchParams.get('period') : 'week';
  const anchorDate = parseDateParam(url.searchParams.get('date'));
  const bounds = periodBounds(period, anchorDate);

  if (req.method === 'GET') {
    const result = await query(
      `SELECT * FROM period_reports
        WHERE user_id=$1 AND period_type=$2 AND period_start=$3::date`,
      [user.id, period, bounds.startDate]
    );
    return sendJson(res, 200, {
      period,
      periodStart: bounds.startDate,
      periodEnd: bounds.endDate,
      report: normalizePeriodReport(result.rows[0] || null)
    });
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET、POST 请求。');
  }

  const body = await readJsonBody(req, { limitBytes: 256_000 });
  const bodyPeriod = PERIODS.has(body.period) ? body.period : period;
  const bodyDate = parseDateParam(body.date || anchorDate);
  const range = periodBounds(bodyPeriod, bodyDate);
  const action = body.action === 'save' ? 'save' : 'generate';

  if (action === 'save') {
    const contentMd = String(body.contentMd || '').slice(0, 120_000);
    if (!contentMd.trim()) return sendError(res, 400, 'CONTENT_REQUIRED', '报告内容不能为空。');

    const result = await query(
      `INSERT INTO period_reports
         (user_id, period_type, period_start, period_end, content_md, generated_data, edited)
       VALUES ($1,$2,$3::date,$4::date,$5,'{}'::jsonb,true)
       ON CONFLICT (user_id, period_type, period_start) DO UPDATE SET
         period_end=EXCLUDED.period_end,
         content_md=EXCLUDED.content_md,
         edited=true,
         updated_at=now()
       RETURNING *`,
      [user.id, bodyPeriod, range.startDate, range.endDate, contentMd]
    );
    return sendJson(res, 200, { report: normalizePeriodReport(result.rows[0]) });
  }

  const existing = await query(
    `SELECT edited FROM period_reports
      WHERE user_id=$1 AND period_type=$2 AND period_start=$3::date`,
    [user.id, bodyPeriod, range.startDate]
  );
  const force = Boolean(body.force);
  if (existing.rows[0]?.edited && !force) {
    return sendError(res, 409, 'REPORT_EDITED', '周期报告已被手动编辑；如需覆盖请显式确认重新生成。');
  }

  const generated = await generatePeriodReport(user.id, {
    period: bodyPeriod,
    date: bodyDate
  });
  const { report, preserved } = await upsertGeneratedPeriodReport(
    user.id,
    bodyPeriod,
    range.startDate,
    range.endDate,
    generated,
    { force }
  );

  return sendJson(res, 200, {
    period: bodyPeriod,
    periodStart: range.startDate,
    periodEnd: range.endDate,
    report: normalizePeriodReport(report),
    generated: generated.data,
    preserved
  });
});
