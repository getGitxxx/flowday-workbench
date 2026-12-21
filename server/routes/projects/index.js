import { requireUser } from '../../../lib/auth.js';
import { sendJson, sendError, readJsonBody, asyncHandler } from '../../../lib/http.js';
import { query } from '../../../lib/db.js';

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function normalizeName(value) {
  const name = String(value || '').trim().slice(0, 60);
  return name;
}

export function normalizeProjectRow(row) {
  return {
    id: row.id,
    name: row.name,
    color: row.color,
    sortIndex: Number(row.sort_index || 0),
    archivedAt: row.archived_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    taskCount: Number(row.task_count || 0),
    doingCount: Number(row.doing_count || 0),
    overdueCount: Number(row.overdue_count || 0)
  };
}

export default asyncHandler(async function projectsRoute(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;

  if (req.method === 'GET') {
    const includeArchived = new URL(req.url, 'http://localhost').searchParams.get('archived') === '1';
    const result = await query(
      `SELECT p.*,
              count(t.id) FILTER (WHERE t.deleted_at IS NULL) AS task_count,
              count(t.id) FILTER (WHERE t.deleted_at IS NULL AND t.status='doing') AS doing_count,
              count(t.id) FILTER (
                WHERE t.deleted_at IS NULL
                  AND t.status <> 'done'
                  AND t.due_date < CURRENT_DATE
              ) AS overdue_count
         FROM projects p
         LEFT JOIN tasks t ON t.project_id=p.id
        WHERE p.user_id=$1
          AND ($2::boolean OR p.archived_at IS NULL)
        GROUP BY p.id
        ORDER BY p.sort_index, p.created_at`,
      [user.id, includeArchived]
    );
    return sendJson(res, 200, { projects: result.rows.map(normalizeProjectRow) });
  }

  if (req.method === 'POST') {
    const body = await readJsonBody(req, { limitBytes: 8_000 });
    const name = normalizeName(body.name);
    if (!name) return sendError(res, 400, 'NAME_REQUIRED', '项目名称不能为空。');

    const color = COLOR_RE.test(body.color || '') ? body.color : '#7aa86b';
    const sortIndex = Number.isFinite(Number(body.sortIndex)) ? Number(body.sortIndex) : 0;

    try {
      const result = await query(
        `INSERT INTO projects (user_id, name, color, sort_index)
         VALUES ($1,$2,$3,$4)
         RETURNING *`,
        [user.id, name, color, sortIndex]
      );
      await query(
        `INSERT INTO audit_log (user_id, action, entity_type, entity_id, metadata)
         VALUES ($1,'project.create','project',$2,$3::jsonb)`,
        [user.id, result.rows[0].id, JSON.stringify({ name })]
      ).catch(() => {});
      return sendJson(res, 201, { project: normalizeProjectRow(result.rows[0]) });
    } catch (error) {
      if (error.code === '23505') {
        return sendError(res, 409, 'PROJECT_EXISTS', '已存在同名项目。');
      }
      throw error;
    }
  }

  res.setHeader('Allow', 'GET, POST');
  return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET、POST 请求。');
});
