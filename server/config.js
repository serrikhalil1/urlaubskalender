// Konfiguration aus Umgebungsvariablen (siehe .env.example).
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Lädt eine vorhandene .env-Datei im Projektordner, ohne bereits gesetzte Variablen zu überschreiben. */
export function loadEnvFile() {
  try {
    process.loadEnvFile(path.join(ROOT, '.env'));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}

export function loadConfig(env = process.env) {
  const nodeEnv = env.NODE_ENV || 'production';
  const isProd = nodeEnv === 'production';
  const port = Number(env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT ist keine gültige Portnummer.');

  const baseUrl = String(env.BASE_URL || `http://localhost:${port}`).replace(/\/+$/, '');
  let base;
  try {
    base = new URL(baseUrl);
  } catch {
    throw new Error('BASE_URL ist keine gültige Adresse (Beispiel: https://urlaub.example.de).');
  }
  if (base.pathname !== '/' && base.pathname !== '') {
    throw new Error('BASE_URL darf keinen Unterpfad enthalten (Beispiel: https://urlaub.example.de).');
  }

  const appSecret = env.APP_SECRET || '';
  // Den eingebauten Ersatzschlüssel gibt es nur für Entwicklung und Tests; jede andere Umgebung braucht einen eigenen
  if (!['development', 'test'].includes(nodeEnv) && appSecret.length < 32) {
    throw new Error('APP_SECRET fehlt oder ist kürzer als 32 Zeichen. Erzeugen mit: node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'base64url\'))"');
  }
  if (isProd && !env.DATABASE_URL) throw new Error('DATABASE_URL fehlt.');

  let trustProxy = false;
  if (env.TRUST_PROXY) {
    trustProxy = /^\d+$/.test(env.TRUST_PROXY) ? Number(env.TRUST_PROXY) : env.TRUST_PROXY === 'true' ? true : env.TRUST_PROXY;
  }

  return {
    nodeEnv,
    isProd,
    port,
    host: env.HOST || '127.0.0.1',
    baseUrl: base.origin,
    secureCookies: base.protocol === 'https:',
    databaseUrl: env.DATABASE_URL || '',
    appSecret: appSecret || 'nur-fuer-entwicklung-und-tests-nicht-produktiv-verwenden',
    trustProxy,
    timezone: env.APP_TIMEZONE || 'Europe/Berlin',
    migrateOnStart: env.MIGRATE_ON_START !== 'false',
    sessionDays: Number(env.SESSION_DAYS || 14),
    // Spätestens nach so vielen Tagen ist eine neue Anmeldung nötig, auch bei laufender Nutzung
    sessionMaxDays: Number(env.SESSION_MAX_DAYS || 30),
    // Nur für Entwicklung und Tests: festes „Heute“ (YYYY-MM-DD)
    fixedToday: !isProd && env.APP_FAKE_TODAY ? env.APP_FAKE_TODAY : null
  };
}
