const fs = require('fs'); const path = require('path');
let client, ready;
async function init() {
  if (ready) return ready;
  ready = (async () => {
    if (process.env.DATABASE_URL) {
      const { Pool } = require('pg');
      // Neon (production): use the POOLED connection string from the Neon console
      // (Connect -> pooled connection), copied exactly, e.g.
      //   postgresql://user:pass@ep-xxxx-pooler.<region>.aws.neon.tech/neondb?sslmode=require&channel_binding=require
      // If the string already says how to do SSL (sslmode=/ssl=), pass NO explicit
      // `ssl` option: an explicit option would override it and, with
      // rejectUnauthorized:false, silently downgrade Neon's verified TLS.
      // (`pg` treats sslmode=require as verified TLS; Neon uses a public CA, so it
      // works as-is, and `pg` safely ignores channel_binding, which libpq/pg_dump use.)
      const url = process.env.DATABASE_URL;
      let host = '', hasSslParam = false;
      try { const u = new URL(url); host = u.hostname;
        hasSslParam = u.searchParams.has('sslmode') || u.searchParams.has('ssl'); } catch { /* let pg report a bad URL */ }
      const local = ['localhost', '127.0.0.1', '::1'].includes(host);
      const config = { connectionString: url,
        // Small pool: one free Render instance, and Neon free prefers its pooler
        // over many direct connections. Generous connect timeout for cold starts
        // (a sleeping API / suspended Neon compute can take a few seconds to wake).
        max: Math.max(1, +process.env.PG_POOL_MAX || 5),
        idleTimeoutMillis: 30000, connectionTimeoutMillis: 15000 };
      if (!hasSslParam) {
        // No SSL instruction in the string: none for local dev, SSL for anything remote.
        config.ssl = (process.env.PGSSLMODE === 'disable' || local) ? false : { rejectUnauthorized: false };
      }
      client = new Pool(config);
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
