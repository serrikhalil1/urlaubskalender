// Sicherung und Wiederherstellung: verschlüsselt, vollständig, Zeile für Zeile identisch.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { restoreBackup } from '../server/backup.js';
import { unseal } from '../server/security.js';
import { createTestEnv, seedCompany, shutdown } from './helpers.js';

const PASSWORD = 'Sicherung-2026-geheim';
let env;
let c;
let p;
let ids;

before(async () => {
  env = await createTestEnv({ today: '2026-12-02' });
  ({ clients: c, people: p, ids } = await seedCompany(env));
});
after(shutdown);

/** Vollständiges Abbild der Datenbank, so wie PostgreSQL es ausgibt: jede Zeile jeder Tabelle und alle Zählerstände. */
async function dump(db) {
  const out = {};
  const tables = await db.many("SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY 1");
  for (const { name } of tables) out[name] = (await db.many(`SELECT to_jsonb(t)::text AS row FROM "${name}" t`)).map(r => r.row).sort();
  const seqs = await db.many("SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'S' ORDER BY 1");
  for (const { name } of seqs) out[`seq:${name}`] = await db.one(`SELECT last_value::text AS last, is_called AS called FROM "${name}"`);
  return out;
}

const cookie = client => [...client.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
const backup = (client, password = PASSWORD) =>
  fetch(`${env.base}/api/admin/backup`, { method: 'POST', headers: { 'content-type': 'application/json', origin: env.base, cookie: cookie(client) }, body: JSON.stringify({ password }) });
const restore = (client, file, password = PASSWORD, base = env.base) =>
  fetch(`${base}/api/admin/restore`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', origin: base, cookie: cookie(client), 'x-backup-password': encodeURIComponent(password) }, body: file });

describe('Sicherung und Wiederherstellung', () => {
  let file;
  let before;

  test('Bestand mit allem füllen, was es gibt', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
    assert.equal((await c.admin.put('/api/admin/settings/logo', png, { raw: true, headers: { 'content-type': 'image/png' } })).status, 200);
    assert.equal((await c.admin.patch('/api/admin/settings', { appearance: { appName: 'Ferienplan Müller & Söhne', accent: '#B4233C' } })).status, 200);
    assert.equal((await c.admin.patch('/api/admin/settings', { mail: { enabled: true, host: 'smtp.example.de', port: 587, security: 'starttls', from: 'urlaub@example.de', user: 'urlaub', password: 'smtp-geheim-ÄÖ€' } })).status, 200);
    assert.equal((await c.admin.patch('/api/admin/settings', { auth: { externalUrl: 'https://urlaub.example.test', oidc: { issuer: 'https://login.example.test', clientId: 'kalender', clientSecret: 'oidc-geheim' } } })).status, 200);
    assert.equal((await c.admin.post('/api/admin/groups', { name: '3. OG', departments: [ids.sales] })).status, 201);
    assert.equal((await c.anna.post('/api/absences', { type: 'vacation', start: '2027-03-01', end: '2027-03-05', endHalf: true, substituteId: p.ben })).status, 201);
    assert.equal((await c.admin.patch('/api/admin/settings', { defaults: { sickMark: true } })).status, 200);
    assert.equal((await c.anna.post('/api/absences', { type: 'absent', start: '2027-04-06', end: '2027-04-07', sick: true })).status, 201);
    assert.equal((await env.db.one('SELECT count(*)::int AS n FROM absences WHERE marked_sick')).n, 1);
    assert.equal((await c.carl.post('/api/absences', { type: 'homeoffice', start: '2027-02-10', end: '2027-02-10', visDept: 'busy', visCompany: 'busy' })).status, 201);
    assert.equal((await c.lead.put(`/api/users/${p.ben}/entitlement`, { year: 2027, days: 24.5, correction: -1.5, note: 'Teilzeit „80 %“' })).status, 200);
    assert.equal((await c.admin.patch('/api/admin/settings', { defaults: { selfEntitlement: true } })).status, 200);
    assert.equal((await c.carl.put('/api/me/entitlement', { year: 2027, days: 18 })).status, 200);
    // ein gelöschter Eintrag hinterlässt eine Lücke im Zähler – auch die muss erhalten bleiben
    const gone = await c.ben.post('/api/absences', { type: 'overtime', start: '2027-05-03', end: '2027-05-03' });
    assert.equal((await c.ben.del(`/api/absences/${gone.data.absence.id}`)).status, 200);
  });

  test('nur der Haupt-Admin sichert; das Kennwort braucht eine Mindestlänge', async () => {
    assert.equal((await backup(c.lead)).status, 403);
    assert.equal((await backup(c.admin, 'kurz')).status, 400);
  });

  test('die Sicherung ist verschlüsselt und enthält nichts im Klartext', async () => {
    const res = await backup(c.admin);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-disposition'), /urlaubskalender-sicherung-\d{8}-\d{4}\.ukb/);
    file = Buffer.from(await res.arrayBuffer());
    // Stand unmittelbar nach der Sicherung (einschließlich des Protokolleintrags „Sicherung erstellt“)
    before = await dump(env.db);
    assert.equal(file.subarray(0, 10).toString('ascii'), 'UKBACKUP1\n');
    for (const secret of ['anna@example.de', 'smtp-geheim', 'oidc-geheim', 'Ferienplan', 'special_leave', 'vacation']) assert.equal(file.includes(Buffer.from(secret, 'utf8')), false, secret);
    assert.equal(Number(res.headers.get('x-backup-rows')), Object.entries(before).filter(([k]) => !k.startsWith('seq:')).reduce((n, [, rows]) => n + rows.length, 0));
  });

  test('falsches Kennwort, veränderte oder fremde Dateien werden abgelehnt und ändern nichts', async () => {
    const wrong = await restore(c.admin, file, 'ein-anderes-kennwort');
    assert.deepEqual([wrong.status, (await wrong.json()).error.code], [400, 'backup_wrong_password']);
    const tampered = Buffer.from(file);
    tampered[tampered.length - 40] ^= 0xff;
    assert.equal((await (await restore(c.admin, tampered)).json()).error.code, 'backup_wrong_password');
    const header = Buffer.from(file);
    header[header.indexOf('"rows"') + 8] ^= 0x01;
    assert.equal((await restore(c.admin, header)).status, 400);
    assert.equal((await (await restore(c.admin, Buffer.from('das ist keine Sicherung, sondern irgendein Text mit genug Länge'))).json()).error.code, 'backup_invalid');
    assert.equal((await restore(c.lead, file)).status, 403);
    assert.deepEqual(await dump(env.db), before);
  });

  test('nach beliebigen Änderungen stellt die Sicherung den Stand Zeile für Zeile wieder her', async () => {
    // alles Mögliche verändern, löschen und neu anlegen
    assert.equal((await c.admin.del(`/api/admin/users/${p.carl}`)).status, 200);
    assert.equal((await c.admin.del(`/api/admin/departments/${ids.dev}`)).status, 200);
    assert.equal((await c.admin.del('/api/admin/settings/logo')).status, 200);
    assert.equal((await c.admin.patch('/api/admin/settings', { appearance: { appName: 'Ganz anders' }, mail: { password: 'neu' } })).status, 200);
    assert.equal((await c.admin.post('/api/admin/departments', { name: 'Neu nach der Sicherung' })).status, 201);
    assert.equal((await c.anna.post('/api/absences', { type: 'vacation', start: '2027-08-02', end: '2027-08-13' })).status, 201);
    assert.equal((await c.ben.patch('/api/me', { theme: 'dark', locale: 'en' })).status, 200);
    assert.notDeepEqual(await dump(env.db), before);

    const res = await restore(c.admin, file);
    assert.equal(res.status, 200);
    const out = await res.json();
    assert.equal(out.rows, Object.entries(before).filter(([k]) => !k.startsWith('seq:')).reduce((n, [, rows]) => n + rows.length, 0));
    assert.deepEqual(out.migrated, []);
    assert.deepEqual(await dump(env.db), before);

    // die Anwendung arbeitet mit dem alten Stand weiter: Anmeldungen, Einstellungen, Zugangsdaten, Logo, gelöschte Person
    assert.equal((await c.carl.get('/api/me')).data.user.id, p.carl);
    assert.equal((await env.client().get('/api/public')).data.appName, 'Ferienplan Müller & Söhne');
    assert.equal(await env.app.settings.mailPassword(), 'smtp-geheim-ÄÖ€');
    assert.equal(await env.app.settings.oidcSecret(), 'oidc-geheim');
    assert.equal((await env.client().get('/api/public/logo')).status, 200);
    // neue Einträge erhalten die nächste Nummer hinter der Lücke, nicht eine bereits vergebene
    const next = await c.ben.post('/api/absences', { type: 'homeoffice', start: '2027-06-01', end: '2027-06-01' });
    assert.equal(next.status, 201);
    assert.equal(before.absences.some(r => JSON.parse(r).id === next.data.absence.id), false);
  });

  test('auf einer anderen Installation mit anderem Schlüssel bleiben die Zugangsdaten lesbar', async () => {
    const other = await createTestEnv({ today: '2026-12-02' });
    const appSecret = 'ein-ganz-anderer-schluessel-fuer-die-zweite-installation';
    const out = await restoreBackup({ db: other.db, settings: other.app.settings, oidc: other.app.oidc, config: { ...other.config, appSecret } }, file, PASSWORD);
    assert.equal(out.rows > 20, true);
    const after = await dump(other.db);
    // identisch bis auf die zwei neu verschlüsselten Zugangsdaten in den Einstellungen
    for (const key of Object.keys(before)) if (key !== 'settings') assert.deepEqual(after[key], before[key], key);
    const value = name => JSON.parse(after.settings.find(r => JSON.parse(r).key === name)).value;
    assert.equal(unseal(value('mail').password, appSecret), 'smtp-geheim-ÄÖ€');
    assert.equal(unseal(value('auth').oidc.clientSecret, appSecret), 'oidc-geheim');
    assert.equal(value('auth').externalUrl, 'https://urlaub.example.test');
  });

  test('eine ältere Sicherung wird eingespielt und danach auf die aktuelle Struktur gebracht; die Zeitzone des Servers spielt keine Rolle', async () => {
    const old = await createTestEnv({ today: '2026-12-02' });
    const seeded = await seedCompany(old);
    // Stand vor Einführung der Gruppen nachstellen
    await old.db.query("DELETE FROM schema_migrations WHERE version = '004_department_groups.sql'");
    await old.db.query('ALTER TABLE departments DROP COLUMN group_id');
    await old.db.query('DROP TABLE department_groups');
    const res = await fetch(`${old.base}/api/admin/backup`, { method: 'POST', headers: { 'content-type': 'application/json', origin: old.base, cookie: cookie(seeded.clients.admin) }, body: JSON.stringify({ password: PASSWORD }) });
    assert.equal(res.status, 200);
    const oldFile = Buffer.from(await res.arrayBuffer());
    const users = (await dump(old.db)).users;

    const target = await createTestEnv({ today: '2026-12-02' });
    await target.db.query("ALTER DATABASE CURRENT SET timezone TO 'Asia/Tokyo'").catch(() => {});
    const out = await restoreBackup({ db: target.db, settings: target.app.settings, oidc: target.app.oidc, config: target.config }, oldFile, PASSWORD);
    assert.deepEqual(out.migrated, ['004_department_groups.sql']);
    const restored = await dump(target.db);
    assert.deepEqual(restored.users, users);
    assert.deepEqual(restored.department_groups, []);
    assert.equal(restored.departments.every(r => JSON.parse(r).group_id === null), true);
    assert.equal(restored.schema_migrations.length, (await dump(env.db)).schema_migrations.length);
  });

  test('eine Sicherung aus einer neueren Fassung wird abgelehnt, ohne etwas zu verändern', async () => {
    await env.db.query("INSERT INTO schema_migrations (version) VALUES ('999_zukunft.sql')");
    const res = await backup(c.admin);
    const newer = Buffer.from(await res.arrayBuffer());
    const state = await dump(env.db);
    const out = await restore(c.admin, newer);
    assert.deepEqual([out.status, (await out.json()).error.code], [409, 'backup_newer']);
    assert.deepEqual(await dump(env.db), state);
    await env.db.query("DELETE FROM schema_migrations WHERE version = '999_zukunft.sql'");
  });
});
