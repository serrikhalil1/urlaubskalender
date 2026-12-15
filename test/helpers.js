// Testumgebung: eigenes PostgreSQL (npm-Paket embedded-postgres) in einem temporären Ordner,
// je Testdatei eine frische Datenbank und ein Server auf einem freien Port.
import EmbeddedPostgres from 'embedded-postgres';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';
import { loadConfig } from '../server/config.js';
import { createDb } from '../server/db.js';
import { migrate } from '../server/migrate.js';

let postgres = null;
let counter = 0;
const cleanups = [];

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function startPostgres() {
  if (postgres) return postgres;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'urlaubskalender-test-'));
  const port = await freePort();
  const instance = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'test', port, persistent: false, onLog: () => {}, onError: () => {} });
  await instance.initialise();
  await instance.start();
  postgres = { instance, port, dir };
  return postgres;
}

/**
 * Startet eine Anwendung mit leerer Datenbank.
 * today: festes „Heute“ für reproduzierbare Tests. Verschickte E-Mails landen in env.mails.
 */
export async function createTestEnv({ today = '2026-12-02' } = {}) {
  const pg = await startPostgres();
  const name = `test_${process.pid}_${++counter}`;
  await pg.instance.createDatabase(name);
  const port = await freePort();
  const config = loadConfig({
    NODE_ENV: 'test',
    PORT: String(port),
    BASE_URL: `http://127.0.0.1:${port}`,
    DATABASE_URL: `postgres://postgres:test@127.0.0.1:${pg.port}/${name}`,
    APP_SECRET: 'test-secret-test-secret-test-secret-1234567890',
    APP_FAKE_TODAY: today
  });
  const db = createDb(config.databaseUrl);
  await migrate(db);
  const mails = [];
  const logs = [];
  const built = await createApp({
    db,
    config,
    log: line => logs.push(String(line)),
    mailTransportFactory: () => ({
      async sendMail(message) {
        mails.push(message);
      }
    })
  });
  const http = await new Promise(resolve => {
    const listener = built.server.listen(port, '127.0.0.1', () => resolve(listener));
  });
  const env = {
    base: config.baseUrl,
    config,
    db,
    app: built.app,
    mails,
    logs,
    setupCode: built.app.state.setupCode,
    client: () => new Client(config.baseUrl),
    async close() {
      built.stop();
      await new Promise(resolve => http.close(resolve));
      await db.end();
    }
  };
  cleanups.push(() => env.close());
  return env;
}

/** Am Ende einer Testdatei aufrufen: beendet Server und Datenbank. */
export async function shutdown() {
  for (const fn of cleanups.splice(0)) await fn().catch(() => {});
  if (postgres) {
    await postgres.instance.stop().catch(() => {});
    await fs.rm(postgres.dir, { recursive: true, force: true }).catch(() => {});
    postgres = null;
  }
}

/** Kleiner HTTP-Client mit Cookie-Speicher (ein Client = ein Browser). */
export class Client {
  constructor(base) {
    this.base = base;
    this.cookies = new Map();
  }

  async request(method, url, body, { headers = {}, raw = false, redirect = 'manual' } = {}) {
    const h = { ...headers };
    if (this.cookies.size) h.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    let payload;
    if (body !== undefined && !raw) {
      h['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    } else if (raw) {
      payload = body;
    }
    if (method !== 'GET' && !('origin' in h)) h.origin = this.base;
    const res = await fetch(url.startsWith('http') ? url : this.base + url, { method, headers: h, body: payload, redirect });
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(';');
      const idx = pair.indexOf('=');
      const key = pair.slice(0, idx).trim();
      const value = pair.slice(idx + 1).trim();
      if (value === '' || /max-age=0|expires=thu, 01 jan 1970/i.test(line)) this.cookies.delete(key);
      else this.cookies.set(key, value);
    }
    const type = res.headers.get('content-type') || '';
    const data = type.includes('application/json') ? await res.json() : await res.text();
    return { status: res.status, data, headers: res.headers };
  }

  get(url, opts) {
    return this.request('GET', url, undefined, opts);
  }
  post(url, body = {}, opts) {
    return this.request('POST', url, body, opts);
  }
  patch(url, body = {}, opts) {
    return this.request('PATCH', url, body, opts);
  }
  put(url, body = {}, opts) {
    return this.request('PUT', url, body, opts);
  }
  del(url, opts) {
    return this.request('DELETE', url, undefined, opts);
  }
}

/**
 * Legt eine kleine Firma an und liefert angemeldete Clients:
 *   admin (Haupt-Admin, ohne Abteilung), lead (Teamleitung Vertrieb), anna und ben (Vertrieb), carl (Entwicklung).
 * Standorte: Karlsruhe (BW) und Hamburg (HH). Vertrieb: Mindestbesetzung 2.
 */
export async function seedCompany(env) {
  const admin = env.client();
  const password = 'geheimes-test-passwort';
  let r = await admin.post('/api/setup', { code: env.setupCode, firstName: 'Ada', lastName: 'Admin', email: 'admin@example.de', password });
  if (r.status !== 201) throw new Error(`Einrichtung fehlgeschlagen: ${JSON.stringify(r.data)}`);

  const created = async (url, body) => {
    const res = await admin.post(url, body);
    if (res.status !== 201) throw new Error(`${url}: ${res.status} ${JSON.stringify(res.data)}`);
    return res.data.id;
  };
  const ka = await created('/api/admin/locations', { name: 'Karlsruhe', state: 'BW' });
  const hh = await created('/api/admin/locations', { name: 'Hamburg', state: 'HH' });
  const sales = await created('/api/admin/departments', { name: 'Vertrieb', minStaff: 2 });
  const dev = await created('/api/admin/departments', { name: 'Entwicklung' });

  const people = {};
  const clients = { admin };
  const defs = [
    ['lead', 'Lena', 'Leitung', sales, ka],
    ['anna', 'Anna', 'Arnold', sales, ka],
    ['ben', 'Ben', 'Berger', sales, hh],
    ['carl', 'Carl', 'Conrad', dev, ka]
  ];
  for (const [key, firstName, lastName, departmentId, locationId] of defs) {
    const id = await created('/api/admin/users', { firstName, lastName, email: `${key}@example.de`, departmentId, locationId });
    people[key] = id;
    const invite = await admin.post(`/api/admin/users/${id}/invite`);
    const token = invite.data.url.split('/').pop();
    const c = env.client();
    r = await c.post('/api/auth/password/set', { token, password });
    if (r.status !== 200) throw new Error(`Passwort setzen fehlgeschlagen: ${JSON.stringify(r.data)}`);
    clients[key] = c;
  }
  r = await admin.patch(`/api/admin/departments/${sales}`, { leads: [people.lead] });
  if (r.status !== 200) throw new Error('Teamleitung setzen fehlgeschlagen');
  // Die Sitzung der Teamleitung kennt die neue Rolle sofort (wird je Anfrage gelesen).
  const me = await admin.get('/api/me');
  people.admin = me.data.user.id;
  return { clients, people, ids: { ka, hh, sales, dev }, password };
}
