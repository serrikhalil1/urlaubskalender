// Start für Entwicklung und zum Ausprobieren: npm run dev
//
// Ist keine DATABASE_URL gesetzt, startet das Skript ein projektlokales PostgreSQL (npm-Paket
// embedded-postgres, keine Systeminstallation). Die Daten liegen außerhalb des Projektordners unter
// ~/.local/share/urlaubskalender-dev (anderer Ort: DEV_PG_DIR), weil PostgreSQL nicht auf einem
// Netzlaufwerk laufen soll.
//
//   npm run dev          Server starten
//   npm run seed:demo    Server starten und – nur bei leerer Datenbank – Beispieldaten anlegen
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, loadEnvFile } from '../server/config.js';
import { start } from '../server/start.js';

loadEnvFile();
process.env.NODE_ENV ||= 'development';
if (process.env.NODE_ENV === 'production') {
  console.error('npm run dev ist nicht für den Produktivbetrieb gedacht. Dort bitte npm start verwenden.');
  process.exit(1);
}

let postgres = null;
if (!process.env.DATABASE_URL) {
  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  const dataDir = process.env.DEV_PG_DIR || path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'urlaubskalender-dev', 'pgdata');
  const port = Number(process.env.DEV_PG_PORT || 54330);
  const fresh = !fs.existsSync(path.join(dataDir, 'PG_VERSION'));
  postgres = new EmbeddedPostgres({ databaseDir: dataDir, user: 'postgres', password: 'postgres', port, persistent: true, onLog: () => {}, onError: () => {} });
  try {
    if (fresh) await postgres.initialise();
    await postgres.start();
    if (fresh) await postgres.createDatabase('urlaubskalender');
  } catch (err) {
    console.error(`Lokales PostgreSQL konnte nicht gestartet werden (Ordner ${dataDir}, Port ${port}): ${err?.message || err}`);
    console.error('Läuft bereits ein Entwicklungsserver? Sonst einen anderen Port mit DEV_PG_PORT wählen.');
    process.exit(1);
  }
  process.env.DATABASE_URL = `postgres://postgres:postgres@127.0.0.1:${port}/urlaubskalender`;
  console.log(`Lokales PostgreSQL läuft (Daten: ${dataDir}, Port ${port}).`);
}

let running;
try {
  running = await start(loadConfig());
  if (process.argv.includes('--seed')) {
    const { seedDemo } = await import('./seed-demo.js');
    await seedDemo(running);
  }
} catch (err) {
  console.error(`Start fehlgeschlagen: ${err.message}`);
  process.exitCode = 1;
  await running?.stop().catch(() => {});
  await postgres?.stop().catch(() => {});
}

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  await running?.stop().catch(() => {});
  await postgres?.stop().catch(() => {});
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
