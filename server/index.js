// Einstiegspunkt für den Betrieb: npm start
import { loadConfig, loadEnvFile } from './config.js';
import { start } from './start.js';

loadEnvFile();

let running;
try {
  running = await start(loadConfig());
} catch (err) {
  console.error(`Start fehlgeschlagen: ${err.message}`);
  process.exit(1);
}

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  await running.stop().catch(() => {});
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
