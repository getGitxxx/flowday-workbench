import { requireUser } from '../../../lib/auth.js';
import { sendJson, sendError, readJsonBody, asyncHandler } from '../../../lib/http.js';
import { query, withTransaction } from '../../../lib/db.js';
import { normalizeViewConfig, viewRow } from '../../../lib/views.js';

export default asyncHandler(async function viewsCollection(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;

  if (req.method === 'GET') {
    const result = await query(
      `SELECT * FROM saved_views WHERE user_id = $1 ORDER BY sort_index ASC, created_at ASC`,
      [user.id]
    );
    return sendJson(res, 200, { views: result.rows.map(viewRow) });
  }

  if (req.method === 'POST') {
    const body = await readJsonBody(req, { limitBytes: 32_000 });
    const name = String(body.name || '').trim().slice(0, 80);
    if (!name) return sendError(res, 400, 'NAME_REQUIRED', '视图名称不能为空。');

    let config;
    try {
      config = normalizeViewConfig(body.config || body);
    } catch (error) {
      return sendError(res, error.statusCode || 400, error.code || 'INVALID_CONFIG', error.message);
    }

    const makeDefault = Boolean(body.isDefault);
    const view = await withTransaction(async (client) => {
      const maxOrder = await client.query(
        `SELECT COALESCE(MAX(sort_index) + 1, 0) AS next_index FROM saved_views WHERE user_id = $1`,
        [user.id]
      );
      const sortIndex = Number(maxOrder.rows[0].next_index);

      if (makeDefault) {
        await client.query(`UPDATE saved_views SET is_default = false WHERE user_id = $1`, [user.id]);
      }

      const inserted = await client.query(
        `INSERT INTO saved_views (user_id, name, config, is_default, sort_index)
         VALUES ($1, $2, $3::jsonb, $4, $5)
         RETURNING *`,
        [user.id, name, JSON.stringify(config), makeDefault, sortIndex]
      );
      return inserted.rows[0];
    });

    return sendJson(res, 201, { view: viewRow(view) });
  }

  res.setHeader('Allow', 'GET, POST');
  return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET、POST 请求。');
});
