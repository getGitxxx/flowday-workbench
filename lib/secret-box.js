import crypto from 'node:crypto';

const PREFIX = 'v1';

function deriveKey() {
  const secret = process.env.APP_SECRET;
  if (!secret || secret.length < 16) {
    throw new Error('APP_SECRET 未配置或长度不足，无法加密通知凭据。');
  }
  // Domain-separated 32-byte key derived from APP_SECRET.
  return crypto.createHash('sha256').update(`flowday-notification:${secret}`).digest();
}

export function encryptSecret(plaintext) {
  if (plaintext === null || plaintext === undefined || plaintext === '') return '';
  const key = deriveKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    PREFIX,
    iv.toString('base64url'),
    tag.toString('base64url'),
    encrypted.toString('base64url')
  ].join('.');
}

export function decryptSecret(payload) {
  if (!payload) return '';
  const parts = String(payload).split('.');
  if (parts.length !== 4 || parts[0] !== PREFIX) {
    throw new Error('不支持的加密配置版本。');
  }
  const [, ivPart, tagPart, dataPart] = parts;
  const key = deriveKey();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivPart, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagPart, 'base64url'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataPart, 'base64url')),
    decipher.final()
  ]);
  return decrypted.toString('utf8');
}

export function maskSecret(value) {
  const text = String(value || '');
  if (!text) return '';
  if (text.length <= 8) return '••••';
  return `${'•'.repeat(8)}${text.slice(-4)}`;
}

export function maskWebhookUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw);
    // Drop query strings because they often carry tokens.
    const segments = url.pathname.split('/').filter(Boolean);
    const maskedSegments = segments.map((segment, index) => {
      if (index < segments.length - 1) return segment;
      if (segment.length <= 8) return '••••';
      return `${segment.slice(0, 3)}…${segment.slice(-4)}`;
    });
    return `${url.origin}/${maskedSegments.join('/')}`;
  } catch {
    return maskSecret(raw);
  }
}
