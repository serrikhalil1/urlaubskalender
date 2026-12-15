// Verwaltung: Benutzer, Abteilungen, Standorte, Einstellungen, Logo, Kontingente, CSV, Kalender-Abo, Protokoll, E-Mail.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { createTestEnv, seedCompany, shutdown } from './helpers.js';

let env;
let c;
let p;
let ids;

before(async () => {
  env = await createTestEnv({ today: '2026-12-02' });
  ({ clients: c, people: p, ids } = await seedCompany(env));
});
after(shutdown);

describe('Benutzer, Abteilungen, Standorte', () => {
  test('E-Mail-Adressen sind eindeutig (ohne Rücksicht auf Groß- und Kleinschreibung)', async () => {
    const r = await c.admin.post('/api/admin/users', { firstName: 'Anna', lastName: 'Zwei', email: 'ANNA@example.de' });
    assert.equal(r.status, 409);
    assert.equal(r.data.error.code, 'email_taken');
  });

  test('der letzte Haupt-Admin kann sich weder herabstufen noch löschen', async () => {
    const demote = await c.admin.patch(`/api/admin/users/${p.admin}`, { isAdmin: false });
    assert.equal(demote.status, 409);
    assert.equal(demote.data.error.code, 'last_admin');
    assert.equal((await c.admin.patch(`/api/admin/users/${p.admin}`, { active: false })).status, 409);
    assert.equal((await c.admin.del(`/api/admin/users/${p.admin}`)).status, 409);
    // Mit einem zweiten Haupt-Admin geht es
    assert.equal((await c.admin.patch(`/api/admin/users/${p.lead}`, { isAdmin: true })).status, 200);
    assert.equal((await c.lead.get('/api/admin/users')).status, 200);
    assert.equal((await c.admin.patch(`/api/admin/users/${p.lead}`, { isAdmin: false })).status, 200);
    assert.equal((await c.lead.get('/api/admin/users')).status, 403);
  });

  test('Jahresanspruch beim Anlegen und der Standard für alle anderen', async () => {
    const created = await c.admin.post('/api/admin/users', { firstName: 'Dora', lastName: 'Dreißig', email: 'dora@example.de', departmentId: ids.dev, locationId: ids.ka, annualDays: 25 });
    assert.equal(created.status, 201);
    let list = (await c.admin.get('/api/admin/users')).data.users;
    assert.equal(list.find(u => u.id === created.data.id).annualDays, 25);
    assert.equal(list.find(u => u.id === p.anna).annualDays, 30);
    assert.equal((await c.admin.patch('/api/admin/settings', { defaults: { annualDays: 28 } })).status, 200);
    list = (await c.admin.get('/api/admin/users')).data.users;
    assert.equal(list.find(u => u.id === p.anna).annualDays, 28);
    assert.equal(list.find(u => u.id === created.data.id).annualDays, 25);
    await c.admin.patch('/api/admin/settings', { defaults: { annualDays: 30 } });
    assert.equal((await c.admin.del(`/api/admin/users/${created.data.id}`)).status, 200);
  });

  test('Standorte: belegte lassen sich nicht löschen, Sonderregeln je Standort wirken auf die Feiertage', async () => {
    const inUse = await c.admin.del(`/api/admin/locations/${ids.ka}`);
    assert.equal(inUse.status, 409);
    assert.equal(inUse.data.error.code, 'location_in_use');
    const mu = await c.admin.post('/api/admin/locations', { name: 'Nürnberg', state: 'BY', options: { assumption: false } });
    assert.equal(mu.status, 201);
    const list = (await c.admin.get('/api/admin/locations')).data.locations;
    assert.equal(list.find(l => l.name === 'Nürnberg').holidays, 12);
    assert.equal((await c.admin.patch(`/api/admin/locations/${mu.data.id}`, { options: { assumption: true, augsburg: true } })).status, 200);
    assert.equal((await c.admin.get('/api/admin/locations')).data.locations.find(l => l.name === 'Nürnberg').holidays, 14);
    assert.equal((await c.admin.post('/api/admin/locations', { name: 'nürnberg', state: 'BY' })).status, 409);
    assert.equal((await c.admin.del(`/api/admin/locations/${mu.data.id}`)).status, 200);
  });

  test('Abteilung löschen lässt die Mitarbeiter bestehen', async () => {
    const d = await c.admin.post('/api/admin/departments', { name: 'Lager', minStaff: 1 });
    const u = await c.admin.post('/api/admin/users', { firstName: 'Lars', lastName: 'Lager', email: 'lars@example.de', departmentId: d.data.id });
    assert.equal((await c.admin.del(`/api/admin/departments/${d.data.id}`)).status, 200);
    const lars = (await c.admin.get('/api/admin/users')).data.users.find(x => x.id === u.data.id);
    assert.equal(lars.departmentId, null);
    assert.equal((await c.admin.del(`/api/admin/users/${u.data.id}`)).status, 200);
  });
});

describe('Erscheinungsbild', () => {
  // kleinstes gültiges PNG (1×1 Pixel)
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

  test('Name und Akzentfarbe gelten sofort für alle', async () => {
    assert.equal((await c.admin.patch('/api/admin/settings', { appearance: { accent: 'blau' } })).status, 400);
    const r = await c.admin.patch('/api/admin/settings', { appearance: { appName: 'Urlaub Muster GmbH', accent: '#0f766e' } });
    assert.equal(r.status, 200);
    const pub = await env.client().get('/api/public');
    assert.deepEqual([pub.data.appName, pub.data.accent], ['Urlaub Muster GmbH', '#0F766E']);
  });

  test('Logo hochladen, abrufen und entfernen', async () => {
    assert.equal((await env.client().get('/api/public/logo')).status, 404);
    const denied = await c.anna.request('PUT', '/api/admin/settings/logo', png, { raw: true, headers: { 'content-type': 'image/png' } });
    assert.equal(denied.status, 403);
    const wrong = await c.admin.request('PUT', '/api/admin/settings/logo', Buffer.from('GIF89a'), { raw: true, headers: { 'content-type': 'image/gif' } });
    assert.ok([400, 415].includes(wrong.status));
    const up = await c.admin.request('PUT', '/api/admin/settings/logo', png, { raw: true, headers: { 'content-type': 'image/png' } });
    assert.equal(up.status, 200);
    assert.ok(up.data.appearance.logoVersion);
    const res = await fetch(`${env.base}/api/public/logo`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/png');
    // Schutz für hochgeladene SVG-Dateien: beim direkten Aufruf laufen keine Skripte
    assert.match(res.headers.get('content-security-policy'), /sandbox/);
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), png);
    const big = await c.admin.request('PUT', '/api/admin/settings/logo', Buffer.alloc(600 * 1024, 1), { raw: true, headers: { 'content-type': 'image/png' } });
    assert.equal(big.status, 413);
    assert.equal((await c.admin.del('/api/admin/settings/logo')).status, 200);
    assert.equal((await env.client().get('/api/public/logo')).status, 404);
  });

  test('die Oberfläche wird mit strenger Sicherheitsrichtlinie ausgeliefert', async () => {
    const res = await fetch(`${env.base}/einstellungen`);
    assert.equal(res.status, 200);
    const csp = res.headers.get('content-security-policy');
    assert.match(csp, /script-src 'self'/);
    assert.match(csp, /style-src 'self'/);
    assert.equal(csp.includes('unsafe-inline'), false);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(await res.text(), /<div class="uk" id="app">/);
  });
});

describe('Teamleitung: Kontingente, Export, Protokoll', () => {
  test('Anspruch und Korrektur pflegen', async () => {
    const r = await c.lead.put(`/api/users/${p.anna}/entitlement`, { year: 2026, days: 28, correction: '1,5', note: 'Resturlaub aus Altsystem' });
    assert.equal(r.status, 200);
    assert.deepEqual([r.data.quota.entitlement, r.data.quota.correction, r.data.quota.total], [28, 1.5, 29.5]);
    assert.equal((await c.lead.put(`/api/users/${p.anna}/entitlement`, { year: 2026, days: 28.3 })).status, 400);
    assert.equal((await c.lead.put(`/api/users/${p.carl}/entitlement`, { year: 2026, days: 10 })).status, 403);
  });

  test('Übersicht der Abteilung und CSV-Export', async () => {
    await c.anna.post('/api/absences', { type: 'vacation', start: '2026-12-07', end: '2026-12-08' });
    // Namen, die eine Tabellenkalkulation als Formel deuten könnte, werden entschärft
    await c.admin.patch(`/api/admin/users/${p.ben}`, { lastName: '=SUMME(A1:A9)' });
    const o = await c.lead.get(`/api/departments/${ids.sales}/overview?year=2026`);
    assert.equal(o.status, 200);
    const anna = o.data.members.find(m => m.id === p.anna);
    assert.deepEqual([anna.entitlement, anna.correction, anna.planned, anna.free], [28, 1.5, 2, 27.5]);
    assert.equal(o.data.totals.planned, 2);
    assert.equal(o.data.todayInfo.total, 3);

    const res = await fetch(`${env.base}/api/departments/${ids.sales}/export.csv?year=2026`, { headers: { cookie: [...c.lead.cookies].map(([k, v]) => `${k}=${v}`).join('; ') } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/csv/);
    assert.match(res.headers.get('content-disposition'), /urlaub-vertrieb-2026\.csv/);
    const bytes = Buffer.from(await res.arrayBuffer());
    // Die Datei beginnt mit der UTF-8-Kennung, damit Excel Umlaute richtig liest
    assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    const lines = bytes.subarray(3).toString('utf8').trim().split('\r\n');
    assert.equal(lines[0], 'Abteilung;Jahr;Name;Standort;Anspruch;Korrektur;Genommen;Geplant;Frei');
    assert.ok(lines.includes('Vertrieb;2026;Arnold, Anna;Karlsruhe;28;1,5;0;2;27,5'));
    assert.ok(lines.some(l => l.includes("'=SUMME(A1:A9), Ben")));
    await c.admin.patch(`/api/admin/users/${p.ben}`, { lastName: 'Berger' });
  });

  test('Protokoll: wer hat wann was geändert', async () => {
    const mine = await c.anna.post('/api/absences', { type: 'homeoffice', start: '2026-12-09', end: '2026-12-09' });
    await c.lead.del(`/api/absences/${mine.data.absence.id}`);
    const log = await c.lead.get(`/api/departments/${ids.sales}/log`);
    assert.equal(log.status, 200);
    const [last, before] = log.data.entries;
    assert.deepEqual([last.action, last.actor, last.subject, last.details.type], ['absence.cancel', 'Lena Leitung', 'Anna Arnold', 'homeoffice']);
    assert.deepEqual([before.action, before.actor], ['absence.create', 'Anna Arnold']);
    assert.ok(log.data.entries.some(e => e.action === 'entitlement.update'));
    // Mitarbeiter sehen kein Protokoll, die Teamleitung nur das der eigenen Abteilung, der Haupt-Admin alles
    assert.equal((await c.anna.get(`/api/departments/${ids.sales}/log`)).status, 403);
    assert.equal((await c.lead.get(`/api/departments/${ids.dev}/log`)).status, 403);
    assert.equal((await c.lead.get('/api/admin/log')).status, 403);
    const all = await c.admin.get('/api/admin/log?limit=200');
    assert.ok(all.data.entries.some(e => e.action === 'settings.update'));
    assert.ok(all.data.entries.some(e => e.action === 'user.create'));
  });

  test('Mindestbesetzung festlegen', async () => {
    assert.equal((await c.lead.put(`/api/departments/${ids.sales}/min-staff`, { minStaff: 3 })).status, 200);
    assert.equal((await c.lead.get(`/api/departments/${ids.sales}/overview`)).data.department.minStaff, 3);
    assert.equal((await c.lead.put(`/api/departments/${ids.dev}/min-staff`, { minStaff: 1 })).status, 403);
    await c.lead.put(`/api/departments/${ids.sales}/min-staff`, { minStaff: 2 });
  });
});

describe('Kalender-Abo', () => {
  test('liefert die eigenen Abwesenheiten und Betriebsferien; ein neuer Link macht den alten ungültig', async () => {
    await c.admin.post('/api/company-holidays', { name: 'Jahreswechsel', start: '2026-12-28', end: '2026-12-31', departmentId: null });
    await c.anna.post('/api/absences', { type: 'vacation', start: '2026-12-14', end: '2026-12-15', startHalf: true });
    const url = (await c.anna.get('/api/me')).data.user.icalUrl;
    const res = await fetch(url);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/calendar/);
    const ics = await res.text();
    assert.match(ics, /^BEGIN:VCALENDAR\r\n/);
    assert.match(ics, /DTSTART;VALUE=DATE:20261214\r\nDTEND;VALUE=DATE:20261216\r\nSUMMARY:Urlaub \(ab Mittag\)/);
    assert.match(ics, /SUMMARY:Betriebsferien: Jahreswechsel/);
    assert.match(ics, /END:VCALENDAR\r\n$/);
    const renewed = await c.anna.post('/api/me/ical-token');
    assert.notEqual(renewed.data.icalUrl, url);
    assert.equal((await fetch(url)).status, 404);
    assert.equal((await fetch(renewed.data.icalUrl)).status, 200);
  });
});

describe('E-Mail-Benachrichtigungen', () => {
  const flush = async () => {
    await env.app.mailer.flush();
    await env.app.mailer.flush();
    return env.mails.splice(0);
  };

  before(async () => {
    const r = await c.admin.patch('/api/admin/settings', { mail: { enabled: true, host: 'smtp.example.de', port: 587, security: 'starttls', from: 'urlaub@example.de', user: 'urlaub', password: 'smtp-geheim' } });
    assert.equal(r.status, 200);
    assert.equal(r.data.mail.hasPassword, true);
    assert.equal(JSON.stringify(r.data).includes('smtp-geheim'), false);
    await flush();
  });

  test('die Teamleitung erfährt von Einträgen ihrer Abteilung', async () => {
    const r = await c.anna.post('/api/absences', { type: 'vacation', start: '2027-09-06', end: '2027-09-08', substituteId: p.ben });
    assert.equal(r.status, 201);
    const mails = await flush();
    assert.equal(mails.length, 1);
    assert.equal(mails[0].to, 'lead@example.de');
    assert.equal(mails[0].from, 'urlaub@example.de');
    assert.match(mails[0].subject, /^Urlaub eingetragen: Anna Arnold/);
    assert.match(mails[0].text, /Hallo Lena,/);
    assert.match(mails[0].text, /Urlaubstage: 3/);
    assert.match(mails[0].text, /Vertretung: Ben Berger/);
  });

  test('wer betroffen ist, erfährt von Änderungen durch die Teamleitung – in seiner Sprache', async () => {
    await c.anna.patch('/api/me', { locale: 'en' });
    const r = await c.lead.post('/api/absences', { userId: p.anna, type: 'absent', start: '2027-09-13', end: '2027-09-14' });
    const mails = await flush();
    assert.deepEqual(mails.map(m => m.to), ['anna@example.de']);
    assert.match(mails[0].subject, /^Absence added: Anna Arnold/);
    assert.match(mails[0].text, /Lena Leitung added Absence for you\./);
    await c.lead.del(`/api/absences/${r.data.absence.id}`);
    assert.match((await flush())[0].subject, /^Absence cancelled/);
    await c.anna.patch('/api/me', { locale: 'de' });
  });

  test('Benachrichtigungen lassen sich im Profil abschalten; eigene Einträge der Teamleitung lösen keine Mail an sie selbst aus', async () => {
    await c.lead.patch('/api/me', { notifyDept: false });
    await c.anna.post('/api/absences', { type: 'homeoffice', start: '2027-09-20', end: '2027-09-20' });
    assert.equal((await flush()).length, 0);
    await c.lead.patch('/api/me', { notifyDept: true });
    await c.lead.post('/api/absences', { type: 'homeoffice', start: '2027-09-21', end: '2027-09-21' });
    assert.equal((await flush()).length, 0);
  });

  test('Einladung per E-Mail und Test-E-Mail', async () => {
    const invite = await c.admin.post(`/api/admin/users/${p.ben}/invite`);
    assert.equal(invite.data.mailed, true);
    const mails = await flush();
    assert.equal(mails[0].to, 'ben@example.de');
    assert.ok(mails[0].text.includes(invite.data.url));
    assert.equal((await c.admin.post('/api/admin/settings/mail/test', { to: 'pruefung@example.de' })).status, 200);
    assert.equal(env.mails.pop().to, 'pruefung@example.de');
  });
});
