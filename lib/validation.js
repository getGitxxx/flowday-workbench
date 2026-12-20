export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const TASK_ID_RE = /^[\w-]{1,100}$/;

export function parsePagination(url, { defaultLimit = 100, maxLimit = 300 } = {}) {
  const raw = Number(url.searchParams.get('limit') || defaultLimit);
  const limit = Number.isFinite(raw) ? Math.min(Math.max(1, Math.round(raw)), maxLimit) : defaultLimit;
  return { limit };
}

export function requireString(value, field, { min = 1, max = 1000 } = {}) {
  if (typeof value !== 'string' || value.trim().length < min || value.length > max) {
    const error = new Error(`${field} 不合法。`);
    error.statusCode = 400;
    error.code = 'VALIDATION_ERROR';
    throw error;
  }
  return value.trim();
}

export function validateTaskId(taskId) {
  if (typeof taskId !== 'string' || !TASK_ID_RE.test(taskId)) {
    const error = new Error('任务 ID 不合法。');
    error.statusCode = 400;
    error.code = 'INVALID_TASK_ID';
    throw error;
  }
  return taskId;
}

export function validateUuid(id, label = 'ID') {
  if (!UUID_RE.test(String(id || ''))) {
    const error = new Error(`${label} 不合法。`);
    error.statusCode = 400;
    error.code = 'INVALID_ID';
    throw error;
  }
  return id;
}

export async function ensureTaskOwned(client, taskId, userId, { includeDeleted = true } = {}) {
  validateTaskId(taskId);
  const result = await client.query(
    `SELECT id FROM tasks WHERE id=$1 AND user_id=$2 ${includeDeleted ? '' : 'AND deleted_at IS NULL'}`,
    [taskId, userId]
  );
  if (result.rowCount === 0) {
    const error = new Error('任务不存在或无权访问。');
    error.statusCode = 404;
    error.code = 'TASK_NOT_FOUND';
    throw error;
  }
  return true;
}
