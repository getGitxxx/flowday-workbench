import crypto from 'node:crypto';
import { query } from '../../../lib/db.js';
import { hashToken, requireUser } from '../../../lib/auth.js';
import { asyncHandler, readJsonBody, sendJson } from '../../../lib/http.js';

async function handler(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;

  if (req.method === 'GET') {
    const result = await query(
      `SELECT id, name, prefix, last_used_at, revoked_at, created_at
       FROM api_tokens
       WHERE user_id = $1
       ORDER BY created_at DESC`,
      [user.id]
    );
    return sendJson(res, 200, { tokens: result.rows });
  }

  if (req.method !== 'POST') {
    res.setHeader('allow', 'GET, POST');
    return sendJson(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: '仅支持 GET/POST' } });
  }

  const body = await readJsonBody(req);
  const name = String(body.name || '快速捕获').trim().slice(0, 60) || '快速捕获';
  const token = `fdt_${crypto.randomBytes(24).toString('base64url')}`;
  const prefix = token.slice(0, 12);

  const result = await query(
    `INSERT INTO api_tokens (user_id, token_hash, name, prefix)
     VALUES ($1, $2, $3, $4)
     RETURNING id, name, prefix, created_at`,
    [user.id, hashToken(token), name, prefix]
  );

  await query(
    `INSERT INTO audit_log (user_id, action, entity_type, entity_id, metadata)
     VALUES ($1, 'api_token.created', 'api_token', $2, $3::jsonb)`,
    [user.id, result.rows[0].id, JSON.stringify({ name })]
  );

  return sendJson(res, 201, { token, tokenRecord: result.rows[0] });
}

export default asyncHandler(handler);
