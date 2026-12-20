import { requireUser } from '../../../lib/auth.js';
import { sendJson, readJsonBody, asyncHandler } from '../../../lib/http.js';
import { query, withTransaction } from '../../../lib/db.js';
import { generateCalendarToken, hashCalendarToken } from '../../../lib/notifications.js';

const APP_URL = process.env.APP_URL
  || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : 'https://flowday-workbench.vercel.app');

export default asyncHandler(async function calendarTokens(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;

  if (req.method === 'GET') {
    const result = await query(
      `SELECT id,label,last_used_at,created_at,revoked_at
         FROM calendar_tokens
        WHERE user_id=$1 AND revoked_at IS NULL
        ORDER BY created_at DESC`,
      [user.id]
    );
    return sendJson(res, 200, { tokens: result.rows });
  }

  if (req.method === 'POST') {
    const body = await readJsonBody(req, { limitBytes: 8_000 });
    const action = body.action || 'reset';
    const label = String(body.label || 'Personal calendar').slice(0, 80);

    if (action === 'revoke') {
      await query(
        `UPDATE calendar_tokens SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL`,
        [user.id]
      );
      return sendJson(res, 200, { ok: true });
    }

    const token = generateCalendarToken();
    const tokenHash = hashCalendarToken(token);

    await withTransaction(async (client) => {
      if (action === 'reset') {
        await client.query(
          `UPDATE calendar_tokens SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL`,
          [user.id]
        );
      }

      await client.query(
        `INSERT INTO calendar_tokens (user_id, token_hash, label)
         VALUES ($1,$2,$3)`,
        [user.id, tokenHash, label]
      );
    });

    return sendJson(res, 201, {
      token,
      feedUrl: `${APP_URL}/api/calendar/feed?token=${token}`,
      calendarUrl: `${APP_URL}/api/calendar/feed?token=${token}`
    });
  }

  res.setHeader('Allow', 'GET, POST');
  return sendJson(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET、POST 请求。');
});
