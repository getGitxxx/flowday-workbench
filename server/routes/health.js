import { checkDatabase } from '../../lib/db.js';
import { sendJson, sendError } from '../../lib/http.js';

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('allow', 'GET');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET 请求');
  }

  try {
    const db = await checkDatabase();
    return sendJson(res, 200, {
      ok: true,
      service: 'flowday-workbench',
      time: new Date().toISOString(),
      database: {
        connected: true,
        taskCount: Number(db.task_count),
        latestMigration: db.latest_migration || null,
        serverTime: db.server_time
      }
    });
  } catch (error) {
    console.error(JSON.stringify({ level: 'error', scope: 'health', message: error.message }));
    return sendJson(res, 503, {
      ok: false,
      service: 'flowday-workbench',
      database: { connected: false },
      error: { code: 'DATABASE_UNAVAILABLE', message: '数据库尚未就绪或迁移未完成。' }
    });
  }
}
