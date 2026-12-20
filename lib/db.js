import pg from 'pg';

const { Pool } = pg;

let pool;

function getPool() {
  if (pool) return pool;

  const connectionString = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL is not configured');
  }

  pool = new Pool({
    connectionString,
    max: 3,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
    ssl: { rejectUnauthorized: true }
  });

  pool.on('error', (error) => {
    console.error(JSON.stringify({ level: 'error', scope: 'postgres-pool', message: error.message }));
  });

  return pool;
}

export async function query(text, params = []) {
  const client = await getPool().connect();
  try {
    return await client.query(text, params);
  } finally {
    client.release();
  }
}

export async function withTransaction(handler) {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await handler(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function checkDatabase() {
  const result = await query(`
    SELECT
      (SELECT count(*) FROM tasks) AS task_count,
      (SELECT filename FROM schema_migrations ORDER BY filename DESC LIMIT 1) AS latest_migration,
      now() AS server_time
  `);
  return result.rows[0];
}

export async function closePool() {
  if (!pool) return;
  await pool.end();
  pool = undefined;
}
