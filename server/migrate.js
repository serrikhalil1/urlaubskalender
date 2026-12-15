// Wendet die SQL-Dateien aus server/migrations in Reihenfolge an.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createDb } from './db.js';
import { loadConfig, loadEnvFile } from './config.js';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');

export async function migrate(db, log = () => {}) {
  const client = await db.pool.connect();
  try {
    // Verhindert, dass zwei gleichzeitig startende Prozesse dieselbe Migration ausführen.
    await client.query('SELECT pg_advisory_lock(727274001)');
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const done = new Set((await client.query('SELECT version FROM schema_migrations')).rows.map(r => r.version));
    const files = (await fs.readdir(DIR)).filter(f => f.endsWith('.sql')).sort();
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = await fs.readFile(path.join(DIR, file), 'utf8');
      try {
        await client.query('BEGIN');
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
        await client.query('COMMIT');
        log(`Migration angewendet: ${file}`);
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw new Error(`Migration ${file} fehlgeschlagen: ${err.message}`);
      }
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock(727274001)').catch(() => {});
    client.release();
  }
}

// Direkter Aufruf: npm run migrate
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  loadEnvFile();
  const config = loadConfig();
  const db = createDb(config.databaseUrl);
  try {
    await migrate(db, console.log);
    console.log('Datenbank ist auf dem aktuellen Stand.');
  } finally {
    await db.end();
  }
}
