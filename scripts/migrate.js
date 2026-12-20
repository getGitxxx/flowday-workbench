import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const { Client } = pg;
const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.join(here, '..', 'db', 'migrations');

const connectionString =
  process.env.DATABASE_URL_UNPOOLED ||
  process.env.POSTGRES_URL_NON_POOLING ||
  process.env.DATABASE_URL ||
  process.env.POSTGRES_URL;

if (!connectionString) {
  console.error('MIGRATION_FAILED: missing DATABASE_URL or DATABASE_URL_UNPOOLED');
  process.exit(1);
}

const client = new Client({
  connectionString,
  ssl: { rejectUnauthorized: true },
  connectionTimeoutMillis: 15_000
});

async function ensureMigrationTable() {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename TEXT PRIMARY KEY,
      checksum TEXT,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
}

async function appliedMigrations() {
  const result = await client.query('SELECT filename, checksum FROM schema_migrations');
  return new Map(result.rows.map((row) => [row.filename, row.checksum]));
}

function checksumFor(sql) {
  return Buffer.from(sql).toString('base64url').slice(0, 64);
}

async function run() {
  await client.connect();
  await ensureMigrationTable();

  const applied = await appliedMigrations();
  const files = (await fs.readdir(migrationsDir))
    .filter((name) => name.endsWith('.sql'))
    .sort();

  let appliedCount = 0;
  const checksumMismatches = [];

  for (const filename of files) {
    const sql = await fs.readFile(path.join(migrationsDir, filename), 'utf8');
    const checksum = checksumFor(sql);

    if (applied.has(filename)) {
      const storedChecksum = applied.get(filename);
      if (storedChecksum && storedChecksum !== checksum) {
        checksumMismatches.push(filename);
        console.warn(
          `WARNING checksum mismatch for applied migration ${filename}: ` +
          'the committed SQL differs from what was originally applied. ' +
          'Avoid editing applied migrations; add a new numbered migration instead.'
        );
      }
      console.log(`skip ${filename}`);
      continue;
    }


    console.log(`apply ${filename}`);
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query(
        'INSERT INTO schema_migrations (filename, checksum) VALUES ($1, $2)',
        [filename, checksum]
      );
      await client.query('COMMIT');
      appliedCount += 1;
      console.log(`applied ${filename}`);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw new Error(`Migration ${filename} failed: ${error.message}`);
    }
  }

  const { rows } = await client.query('SELECT filename FROM schema_migrations ORDER BY filename');
  const strict = process.env.MIGRATION_CHECKSUM_STRICT === '1';
  if (strict && checksumMismatches.length > 0) {
    throw new Error(`Migration checksum mismatch (strict mode): ${checksumMismatches.join(', ')}`);
  }
  console.log(JSON.stringify({
    ok: true,
    appliedNow: appliedCount,
    checksumMismatches,
    total: rows.length,
    latest: rows.at(-1)?.filename || null
  }));
}

run()
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await client.end().catch(() => {});
  });
