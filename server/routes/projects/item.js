import { requireUser } from '../../../lib/auth.js';
import { sendJson, sendError, readJsonBody, asyncHandler } from '../../../lib/http.js';
import { query } from '../../../lib/db.js';
import { normalizeProjectRow } from './index.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export default asyncHandler(async function projectItemRoute(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;

  const requestUrl = new URL(req.url, 'http://localhost');
  const id = String(req.query?.id || requestUrl.searchParams.get('id') || '');
  if (!UUID_RE.test(id)) return sendError(res, 400, 'INVALID_ID', '项目 ID 不合法。');

  const existing = await query(
    `SELECT * FROM projects WHERE id=$1 AND user_id=$2`,
    [id, user.id]
  );
  if (!existing.rowCount) return sendError(res, 404, 'PROJECT_NOT_FOUND', '项目不存在。');

  if (req.method === 'PATCH') {
    const body = await readJsonBody(req, { limitBytes: 8_000 });
    const fields = [];
    const params = [id, user.id];

    if (body.name !== undefined) {
      const name = String(body.name || '').trim().slice(0, 60);
      if (!name) return sendError(res, 400, 'NAME_REQUIRED', '项目名称不能为空。');
      params.push(name);
      fields.push(`name=$${params.length}`);
    }
    if (body.color !== undefined) {
      if (!COLOR_RE.test(body.color)) return sendError(res, 400, 'INVALID_COLOR', '颜色需为 #RRGGBB。');
      params.push(body.color);
      fields.push(`color=$${params.length}`);
    }
    if (body.sortIndex !== undefined) {
      params.push(Number(body.sortIndex) || 0);
      fields.push(`sort_index=$${params.length}`);
    }
    if (body.archived !== undefined) {
      params.push(Boolean(body.archived));
      fields.push(`archived_at=CASE WHEN $${params.length} THEN COALESCE(archived_at, now()) ELSE NULL END`);
    }

    if (!fields.length) return sendJson(res, 200, { project: normalizeProjectRow(existing.rows[0]) });

    try {
      const result = await query(
        `UPDATE projects SET ${fields.join(', ')}
          WHERE id=$1 AND user_id=$2 RETURNING *`,
        params
      );
      return sendJson(res, 200, { project: normalizeProjectRow(result.rows[0]) });
    } catch (error) {
      if (error.code === '23505') return sendError(res, 409, 'PROJECT_EXISTS', '已存在同名项目。');
      throw error;
    }
  }

  if (req.method === 'DELETE') {
    // Foreign key ON DELETE SET NULL unlinks tasks while preserving them.
    await query(`DELETE FROM projects WHERE id=$1 AND user_id=$2`, [id, user.id]);
    await query(
      `INSERT INTO audit_log (user_id, action, entity_type, entity_id, metadata)
       VALUES ($1,'project.delete','project',$2,'{}'::jsonb)`,
      [user.id, id]
    ).catch(() => {});
    return sendJson(res, 200, { ok: true });
  }

  res.setHeader('Allow', 'PATCH, DELETE');
  return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 PATCH、DELETE 请求。');
});
