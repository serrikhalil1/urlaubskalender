// Startet Datenbankverbindung, Migrationen und Webserver.
import { createApp } from './app.js';
import { createDb } from './db.js';
import { migrate } from './migrate.js';

export async function start(config, { log = console.log } = {}) {
  const db = createDb(config.databaseUrl);
  if (config.migrateOnStart) await migrate(db, log);
  const built = await createApp({ db, config, log });
  const http = await new Promise((resolve, reject) => {
    const listener = built.server.listen(config.port, config.host, () => resolve(listener));
    listener.once('error', reject);
  });
  built.startBackground();
  log(`Urlaubskalender läuft: ${config.baseUrl} (lauscht auf ${config.host}:${config.port})`);
  return {
    ...built,
    db,
    http,
    async stop() {
      built.stop();
      await new Promise(resolve => {
        http.close(resolve);
        // Browser halten Verbindungen offen: ungenutzte sofort schließen, laufende Anfragen nach kurzer Frist
        http.closeIdleConnections();
        setTimeout(() => http.closeAllConnections(), 2000).unref();
      });
      await db.end();
    }
  };
}
