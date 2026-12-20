import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { hashPassword } from '../lib/auth.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const credentialFile = path.join(root, '.auth.local.json');

const connectionString =
  process.env.DATABASE_URL_UNPOOLED ||
  process.env.DATABASE_URL ||
  process.env.POSTGRES_URL_NON_POOLING ||
  process.env.POSTGRES_URL;

if (!connectionString) {
  console.error('BOOTSTRAP_FAILED: missing DATABASE_URL');
  process.exit(1);
}

const email = process.env.AUTH_EMAIL || 'owner@flowday.local';
const reset = process.env.RESET_AUTH === '1';
let password = process.env.AUTH_PASSWORD || '';
let generated = false;

if (!password) {
  password = crypto.randomBytes(18).toString('base64url');
  generated = true;
}

const passwordHash = await hashPassword(password);
const client = new pg.Client({ connectionString, ssl: { rejectUnauthorized: true } });
await client.connect();

try {
  const existing = await client.query('SELECT id FROM users WHERE lower(email) = lower($1)', [email]);

  if (existing.rows[0]) {
    if (!reset) {
      console.log(JSON.stringify({ ok: true, action: 'user_exists', email }));
      process.exit(0);
    }

    await client.query('UPDATE users SET password_hash = $1, updated_at = now() WHERE email = $2', [passwordHash, email]);
    console.log(JSON.stringify({ ok: true, action: 'password_reset', email }));
  } else {
    await client.query(
      `INSERT INTO users (email, password_hash, display_name, role)
       VALUES ($1, $2, 'Owner', 'owner')`,
      [email, passwordHash]
    );
    console.log(JSON.stringify({ ok: true, action: 'user_created', email }));
  }

  const secret = crypto.randomBytes(32).toString('base64url');
  const cronSecret = crypto.randomBytes(32).toString('base64url');
  const record = {
    email,
    password,
    appSecret: process.env.APP_SECRET || secret,
    cronSecret: process.env.CRON_SECRET || cronSecret,
    generatedPassword: generated,
    createdAt: new Date().toISOString(),
    warning: 'This file contains a plaintext bootstrap password. It is gitignored; delete after saving.'
  };

  fs.writeFileSync(credentialFile, JSON.stringify(record, null, 2), { mode: 0o600 });
  try { fs.chmodSync(credentialFile, 0o600); } catch {}
  console.log(JSON.stringify({ ok: true, credentialFile: path.basename(credentialFile) }));
} finally {
  await client.end();
}
