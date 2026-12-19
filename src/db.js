const fs = require('fs'); const path = require('path');
let client, ready;
async function init() {
  if (ready) return ready;
  ready = (async () => {
    if (process.env.DATABASE_URL) {
      const { Pool } = require('pg');
      const ssl = process.env.PGSSLMODE === 'disable' || /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL) ? false : { rejectUnauthorized: false };
      client = new Pool({ connectionString: process.env.DATABASE_URL, ssl, max: 10 });
    } else if (process.env.NODE_ENV === 'test' || process.env.USE_PGLITE === '1') {
      // Real PostgreSQL compiled to WASM (PGlite) — local dev/test only, never production.
      const { PGlite } = await import('@electric-sql/pglite');
      const db = new PGlite(process.env.PGLITE_PATH || undefined);
      client = { query: (sql, p) => db.query(sql, p), exec: (sql) => db.exec(sql), end: () => db.close() };
    } else throw new Error('DATABASE_URL is required (or set USE_PGLITE=1 for local dev)');
    return client;
  })(); return ready;
}
async function query(sql, params = []) { await init(); return client.query(sql, params); }
async function migrate() {
  await init();
  await query(`CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ DEFAULT now())`);
  const dir = path.join(__dirname, '..', 'migrations');
  for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.sql')).sort()) {
    const done = await query('SELECT 1 FROM schema_migrations WHERE name=$1', [f]);
    if (done.rows.length) continue;
    const sql = fs.readFileSync(path.join(dir, f), 'utf8');
    if (client.exec) await client.exec(sql); else await client.query(sql);
    await query('INSERT INTO schema_migrations(name) VALUES($1)', [f]);
    console.log('migration applied:', f);
  }
}
async function close() { if (client?.end) await client.end(); client = null; ready = null; }
module.exports = { query, migrate, init, close };
