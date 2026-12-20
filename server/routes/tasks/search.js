import { requireUser } from '../../../lib/auth.js';
import { sendJson, sendError, asyncHandler } from '../../../lib/http.js';
import { query } from '../../../lib/db.js';
import { TASK_SUMMARY_COLUMNS, rowToTaskSummary } from '../../../lib/tasks-repository.js';

const MAX_LIMIT = 50;

export default asyncHandler(async function searchTasks(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;

  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET 请求。');
  }

  const rawQuery = String(req.query?.q || new URL(req.url, 'http://localhost').searchParams.get('q') || '').trim();
  if (!rawQuery) {
    return sendJson(res, 200, { query: '', tasks: [], externalObjects: [] });
  }
  if (rawQuery.length > 200) {
    return sendError(res, 400, 'QUERY_TOO_LONG', '搜索词不能超过 200 个字符。');
  }

  const url = new URL(req.url, 'http://localhost');
  const requestedLimit = Number.parseInt(req.query?.limit || url.searchParams.get('limit') || '20', 10);
  const includeArchived = (req.query?.includeArchived || url.searchParams.get('includeArchived')) === 'true';
  const limit = Number.isFinite(requestedLimit) ? Math.min(Math.max(requestedLimit, 1), MAX_LIMIT) : 20;
  const like = `%${rawQuery.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;

  const result = await query(
    `
      SELECT ${TASK_SUMMARY_COLUMNS},
             ts_rank_cd(t.search_vector, websearch_to_tsquery('simple', $2)) AS rank
        FROM tasks t
       WHERE t.user_id = $1
         AND t.deleted_at IS NULL
         AND ($4::boolean OR t.archived = false)
         AND (
              t.search_vector @@ websearch_to_tsquery('simple', $2)
              OR t.title ILIKE $3 ESCAPE '\\'
              OR t.note ILIKE $3 ESCAPE '\\'
              OR t.markdown ILIKE $3 ESCAPE '\\'
              OR EXISTS (
                SELECT 1
                  FROM jsonb_array_elements_text(
                    CASE WHEN jsonb_typeof(t.tags) = 'array' THEN t.tags ELSE '[]'::jsonb END
                  ) AS tag
                 WHERE tag ILIKE $3 ESCAPE '\\'
              )
              OR EXISTS (
                SELECT 1
                  FROM task_external_links tel
                  JOIN external_objects eo ON eo.id = tel.external_object_id
                 WHERE tel.task_id = t.id
                   AND (eo.title ILIKE $3 ESCAPE '\\' OR eo.repo_full_name ILIKE $3 ESCAPE '\\')
              )
              OR EXISTS (
                SELECT 1
                  FROM attachments a
                 WHERE a.task_id = t.id
                   AND a.user_id = t.user_id
                   AND a.deleted_at IS NULL
                   AND (
                     a.filename ILIKE $3 ESCAPE '\\'
                     OR COALESCE(a.search_text, '') ILIKE $3 ESCAPE '\\'
                   )
              )
         )
       ORDER BY rank DESC NULLS LAST, t.updated_at DESC
       LIMIT $5
    `,
    [user.id, rawQuery, like, includeArchived, limit]
  );

  const external = await query(
    `
      SELECT eo.id, eo.provider, eo.object_type, eo.repo_full_name,
             eo.number, eo.title, eo.state, eo.url,
             COALESCE(json_agg(DISTINCT tel.task_id) FILTER (WHERE tel.task_id IS NOT NULL), '[]'::json) AS task_ids
        FROM external_objects eo
        LEFT JOIN task_external_links tel ON tel.external_object_id = eo.id
       WHERE eo.user_id = $1
         AND (eo.title ILIKE $2 ESCAPE '\\' OR eo.repo_full_name ILIKE $2 ESCAPE '\\')
       GROUP BY eo.id
       ORDER BY eo.updated_at DESC
       LIMIT 10
    `,
    [user.id, like]
  );

  return sendJson(res, 200, {
    query: rawQuery,
    tasks: result.rows.map(rowToTaskSummary),
    externalObjects: external.rows
  });
});
