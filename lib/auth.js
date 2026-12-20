import crypto from 'node:crypto';
import { query } from './db.js';
import { sendError } from './http.js';

const SESSION_DAYS = 30;
const SESSION_COOKIE = 'flowday_session';

function getAppSecret() {
  return process.env.APP_SECRET || process.env.SESSION_SECRET || 'flowday-development-secret-change-me';
}

export function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function hashIp(ip) {
  return crypto.createHmac('sha256', getAppSecret()).update(String(ip || 'unknown')).digest('hex');
}

export function hashPassword(password) {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16).toString('hex');
    crypto.scrypt(String(password), salt, 64, { N: 16384, r: 8, p: 1 }, (error, derivedKey) => {
      if (error) reject(error);
      else resolve(`scrypt$16384$8$1$${salt}$${derivedKey.toString('hex')}`);
    });
  });
}

export function verifyPassword(password, storedHash) {
  try {
    const [scheme, n, r, p, salt, hash] = String(storedHash || '').split('$');
    if (scheme !== 'scrypt' || !salt || !hash) return Promise.resolve(false);

    return new Promise((resolve, reject) => {
      crypto.scrypt(
        String(password),
        salt,
        Buffer.from(hash, 'hex').length,
        { N: Number(n), r: Number(r), p: Number(p) },
        (error, derivedKey) => {
          if (error) reject(error);
          else {
            const expected = Buffer.from(hash, 'hex');
            resolve(expected.length === derivedKey.length && crypto.timingSafeEqual(expected, derivedKey));
          }
        }
      );
    });
  } catch {
    return Promise.resolve(false);
  }
}

export function parseCookies(req) {
  const header = req.headers.cookie;
  if (!header) return {};

  return Object.fromEntries(
    header.split(';').map((part) => {
      const index = part.indexOf('=');
      if (index === -1) return ['', ''];
      const key = part.slice(0, index).trim();
      const value = part.slice(index + 1).trim();
      return [key, decodeURIComponent(value)];
    }).filter(([key]) => key)
  );
}

function serializeCookie(name, value, options = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/'];
  if (options.maxAge !== undefined) parts.push(`Max-Age=${options.maxAge}`);
  if (options.httpOnly !== false) parts.push('HttpOnly');
  if (options.secure) parts.push('Secure');
  parts.push(`SameSite=${options.sameSite || 'Lax'}`);
  if (options.domain) parts.push(`Domain=${options.domain}`);
  return parts.join('; ');
}

export function sessionCookie(token, req) {
  const secure = req.headers['x-forwarded-proto'] === 'https';
  return serializeCookie(SESSION_COOKIE, token, {
    maxAge: SESSION_DAYS * 24 * 60 * 60,
    secure,
    sameSite: 'Lax'
  });
}

export function clearedSessionCookie(req) {
  const secure = req.headers['x-forwarded-proto'] === 'https';
  return serializeCookie(SESSION_COOKIE, '', {
    maxAge: 0,
    secure,
    sameSite: 'Lax'
  });
}

export async function createSession(userId, req) {
  const token = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  const ip = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress || '';
  const userAgent = String(req.headers['user-agent'] || '').slice(0, 400);

  await query(
    `INSERT INTO auth_sessions (user_id, token_hash, user_agent, ip_hash, expires_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [userId, tokenHash, userAgent, hashIp(ip), expiresAt]
  );

  return token;
}

export async function getSessionUser(req) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (!token) return null;

  const tokenHash = hashToken(token);
  const result = await query(
    `SELECT
       u.id, u.email, u.display_name, u.role,
       s.id AS session_id, s.expires_at, s.revoked_at
     FROM auth_sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1
     LIMIT 1`,
    [tokenHash]
  );

  const session = result.rows[0];
  if (!session) return null;
  if (session.revoked_at || new Date(session.expires_at).getTime() < Date.now()) return null;

  // 低频更新最近活跃时间，避免每个请求都产生写入。
  query(
    `UPDATE auth_sessions SET last_seen_at = now()
     WHERE id = $1 AND last_seen_at < now() - INTERVAL '5 minutes'`,
    [session.session_id]
  ).catch(() => {});

  return {
    id: session.id,
    email: session.email,
    displayName: session.display_name,
    role: session.role,
    sessionId: session.session_id
  };
}

export async function requireUser(req, res) {
  const user = await getSessionUser(req);
  if (user) return user;

  sendError(res, 401, 'UNAUTHORIZED', '请先登录 Flowday。');
  return null;
}

export async function revokeSession(req) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (!token) return;
  await query('UPDATE auth_sessions SET revoked_at = now() WHERE token_hash = $1', [hashToken(token)]);
}

export function getClientIp(req) {
  return req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress || 'unknown';
}

export async function recordLoginAttempt({ userId = null, email = null, req, success }) {
  const ip = getClientIp(req);
  const userAgent = String(req.headers['user-agent'] || '').slice(0, 400);
  await query(
    `INSERT INTO login_attempts (user_id, email, ip_hash, success, user_agent)
     VALUES ($1, $2, $3, $4, $5)`,
    [userId, email ? String(email).toLowerCase().slice(0, 254) : null, hashIp(ip), success, userAgent]
  );
}

export async function isLoginRateLimited(req) {
  const ipHash = hashIp(getClientIp(req));
  const result = await query(
    `SELECT count(*)::int AS count
     FROM login_attempts
     WHERE ip_hash = $1
       AND success = false
       AND created_at > now() - INTERVAL '15 minutes'`,
    [ipHash]
  );
  return Number(result.rows[0]?.count || 0) >= 12;
}

export function timingSafeEqualSecret(provided, expected) {
  if (!provided || !expected) return false;
  const a = Buffer.from(String(provided));
  const b = Buffer.from(String(expected));
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export async function getApiTokenUser(req) {
  const authorization = req.headers.authorization || '';
  const match = authorization.match(/^Bearer\s+(fdt_[A-Za-z0-9_-]+)$/);
  if (!match) return null;

  const token = match[1];
  const tokenHash = hashToken(token);
  const result = await query(
    `SELECT
       u.id, u.email, u.display_name, u.role,
       t.id AS token_id
     FROM api_tokens t
     JOIN users u ON u.id = t.user_id
     WHERE t.token_hash = $1
       AND t.revoked_at IS NULL
     LIMIT 1`,
    [tokenHash]
  );

  const row = result.rows[0];
  if (!row) return null;

  query('UPDATE api_tokens SET last_used_at = now() WHERE id = $1', [row.token_id]).catch(() => {});
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
    tokenId: row.token_id,
    viaApiToken: true
  };
}

export async function requireApiTokenUser(req, res) {
  const user = await getApiTokenUser(req);
  if (user) return user;
  sendError(res, 401, 'INVALID_API_TOKEN', '缺少或无效的捕获 Token。');
  return null;
}

export function requireCronSecret(req) {
  // Never fall back to the user-facing APP_SECRET: cron credentials must be
  // independently rotatable and absent from browser sessions.
  const expected = process.env.CRON_SECRET;
  if (!expected) return false;

  const authorization = req.headers.authorization || '';
  const bearer = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
  const headerSecret = req.headers['x-cron-secret'] || '';
  const provided = bearer || headerSecret;
  return timingSafeEqualSecret(provided, expected);
}
