import { requireUser } from '../../../lib/auth.js';
import { sendJson, sendError, readJsonBody, asyncHandler } from '../../../lib/http.js';
import { query, withTransaction } from '../../../lib/db.js';
import { normalizeViewConfig, viewRow } from '../../../lib/views.js';

function getViewId(req) {
  if (req.query?.id) return req.query.id;
  const match = new URL(req.url, 'http://localhost').pathname.match(/\/api\/views\/([^/?#]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export default asyncHandler(async function viewItem(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;

  const id = getViewId(req);
  if (!id || !UUID_RE.test(id)) {
    return sendError(res, 400, 'INVALID_ID', '视图 ID 不合法。');
  }

  if (req.method === 'PATCH' || req.method === 'POST') {
    const body = await readJsonBody(req, { limitBytes: 32_000 });
    const hasName = Object.prototype.hasOwnProperty.call(body, 'name');
    const hasConfig = Object.prototype.hasOwnProperty.call(body, 'config');
    const hasDefault = Object.prototype.hasOwnProperty.call(body, 'isDefault');

    let config;
    if (hasConfig) {
      try {
        config = normalizeViewConfig(body.config);
      } catch (error) {
        return sendError(res, error.statusCode || 400, error.code || 'INVALID_CONFIG', error.message);
      }
    }

    const row = await withTransaction(async (client) => {
      const existing = await client.query(
        `SELECT * FROM saved_views WHERE id = $1 AND user_id = $2 FOR UPDATE`,
        [id, user.id]
      );
      if (!existing.rows[0]) return null;

      if (body.isDefault === true) {
        await client.query(`UPDATE saved_views SET is_default = false WHERE user_id = $1`, [user.id]);
      }

      const name = hasName ? String(body.name || '').trim().slice(0, 80) : existing.rows[0].name;
      if (!name) throw Object.assign(new Error('视图名称不能为空。'), { statusCode: 400, code: 'NAME_REQUIRED' });

      const result = await client.query(
        `UPDATE saved_views
            SET name = $3,
                config = COALESCE($4::jsonb, config),
                is_default = CASE WHEN $5 THEN true WHEN $6 THEN false ELSE is_default END
          WHERE id = $1 AND user_id = $2
          RETURNING *`,
        [
          id,
          user.id,
          name,
          config ? JSON.stringify(config) : null,
          hasDefault && body.isDefault === true,
          hasDefault && body.isDefault === false
        ]
      );
      return result.rows[0];
    }).catch((error) => {
      if (error.statusCode === 400) {
        sendError(res, 400, error.code, error.message);
        return undefined;
      }
      throw error;
    });

    if (row === undefined && res.headersSent) return;
    if (!row) return sendError(res, 404, 'VIEW_NOT_FOUND', '视图不存在。');
    return sendJson(res, 200, { view: viewRow(row) });
  }

  if (req.method === 'DELETE') {
    const result = await query(
      `DELETE FROM saved_views WHERE id = $1 AND user_id = $2 RETURNING id`,
      [id, user.id]
    );
    if (result.rowCount === 0) return sendError(res, 404, 'VIEW_NOT_FOUND', '视图不存在。');
    return sendJson(res, 200, { ok: true, id });
  }

  res.setHeader('Allow', 'PATCH, POST, DELETE');
  return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 PATCH、POST、DELETE 请求。');
});
