// Regeln, die der Haupt-Admin einschaltet: Genehmigung von Urlaub und Übertrag von Resturlaub.
// „Heute“ ist in diesen Tests Mittwoch, der 2.12.2026; die Benutzerkonten sind an diesem Tag angelegt.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { createTestEnv, seedCompany, shutdown } from './helpers.js';

after(shutdown);

const vacation = (start, end, extra = {}) => ({ type: 'vacation', start, end, ...extra });

describe('Genehmigung', () => {
  let env;
  let c;
  let p;
  let ids;
  let requestId;

  const flush = async () => {
    await env.app.mailer.flush();
    await env.app.mailer.flush();
    return env.mails.splice(0);
  };

  before(async () => {
    env = await createTestEnv({ today: '2026-12-02' });
    ({ clients: c, people: p, ids } = await seedCompany(env));
    let r = await c.admin.patch('/api/admin/settings', { mail: { enabled: true, host: 'smtp.example.de', port: 587, security: 'starttls', from: 'urlaub@example.de' } });
    assert.equal(r.status, 200);
    r = await c.admin.patch('/api/admin/settings', { rules: { approval: true } });
    assert.equal(r.status, 200);
    assert.equal(r.data.rules.approval, true);
    await flush();
  });

  test('ab Werk ist die Genehmigung aus; nur der Haupt-Admin schaltet sie ein', async () => {
    const other = await createTestEnv({ today: '2026-12-02' });
    const seeded = await seedCompany(other);
    assert.equal((await seeded.clients.admin.get('/api/admin/settings')).data.rules.approval, false);
    assert.equal((await seeded.clients.anna.get('/api/me')).data.app.approval, false);
    const r = await seeded.clients.anna.post('/api/absences', vacation('2027-02-01', '2027-02-05'));
    assert.equal(r.data.absence.status, 'approved');
    assert.equal((await seeded.clients.lead.patch('/api/admin/settings', { rules: { approval: true } })).status, 403);
  });

  test('eigener Urlaub ist zunächst beantragt, belegt aber schon das Kontingent', async () => {
    const preview = await c.anna.post('/api/absences/preview', vacation('2027-02-01', '2027-02-05'));
    assert.equal(preview.data.status, 'pending');
    const r = await c.anna.post('/api/absences', vacation('2027-02-01', '2027-02-05'));
    assert.equal(r.status, 201);
    assert.equal(r.data.absence.status, 'pending');
    requestId = r.data.absence.id;
    const mine = await c.anna.get('/api/me/overview?year=2027');
    assert.equal(mine.data.quota.free, 25);

    // Die Teamleitung erfährt davon per E-Mail und sieht den Antrag in ihrer Abteilung
    const mails = await flush();
    assert.equal(mails.length, 1);
    assert.equal(mails[0].to, 'lead@example.de');
    assert.match(mails[0].subject, /beantragt/);
    const overview = await c.lead.get(`/api/departments/${ids.sales}/overview`);
    assert.deepEqual(overview.data.requests.map(x => [x.id, x.userId, x.days]), [[requestId, p.anna, 5]]);
    assert.equal((await c.lead.get('/api/me')).data.requests, 1);
    assert.equal((await c.anna.get('/api/me')).data.requests, 0);
  });

  test('im Kalender ist der Antrag als beantragt erkennbar, aber nur dort, wo auch die Art sichtbar ist', async () => {
    const find = async client => (await client.get('/api/calendar?from=2027-02-01&to=2027-02-28')).data.absences.find(a => a.id === requestId);
    assert.equal((await find(c.ben)).pending, true);
    const carl = await find(c.carl);
    assert.equal(carl.type, 'busy');
    assert.equal('pending' in carl, false);
    assert.equal((await find(c.lead)).status, 'pending');
  });

  test('andere Arten und Einträge durch die Teamleitung gelten sofort', async () => {
    let r = await c.anna.post('/api/absences', { type: 'homeoffice', start: '2027-03-01', end: '2027-03-01' });
    assert.equal(r.data.absence.status, 'approved');
    r = await c.lead.post('/api/absences', vacation('2027-03-08', '2027-03-09', { userId: p.ben }));
    assert.equal(r.data.absence.status, 'approved');
    r = await c.lead.post('/api/absences', vacation('2027-03-10', '2027-03-10'));
    assert.equal(r.data.absence.status, 'approved');
  });

  test('nur Teamleitung der Abteilung oder Haupt-Admin entscheiden', async () => {
    await flush();
    assert.equal((await c.ben.post(`/api/absences/${requestId}/decision`, { approve: true })).status, 403);
    assert.equal((await c.anna.post(`/api/absences/${requestId}/decision`, { approve: true })).status, 403);
    const r = await c.lead.post(`/api/absences/${requestId}/decision`, { approve: true });
    assert.equal(r.status, 200);
    assert.equal(r.data.status, 'approved');
    const mails = await flush();
    assert.deepEqual(mails.map(m => m.to), ['anna@example.de']);
    assert.match(mails[0].subject, /genehmigt/);
    // Ein zweites Mal lässt sich nicht entscheiden
    assert.equal((await c.lead.post(`/api/absences/${requestId}/decision`, { approve: false })).data.error.code, 'not_pending');
  });

  test('wer Zeitraum oder Art ändert, beantragt neu; andere Änderungen lassen die Genehmigung stehen', async () => {
    let r = await c.anna.patch(`/api/absences/${requestId}`, { visCompany: 'type' });
    assert.equal(r.data.absence.status, 'approved');
    r = await c.anna.patch(`/api/absences/${requestId}`, { end: '2027-02-08' });
    assert.equal(r.data.absence.status, 'pending');
  });

  test('ein abgelehnter Antrag gibt die Tage frei und bleibt mit Begründung sichtbar', async () => {
    await flush();
    const r = await c.lead.post(`/api/absences/${requestId}/decision`, { approve: false, note: 'Messe in dieser Woche' });
    assert.equal(r.data.status, 'rejected');
    const mails = await flush();
    assert.match(mails[0].subject, /abgelehnt/);
    assert.match(mails[0].text, /Messe in dieser Woche/);

    const mine = await c.anna.get('/api/me/overview?year=2027');
    assert.equal(mine.data.quota.free, 30);
    assert.equal(mine.data.absences.some(a => a.id === requestId), false);
    assert.deepEqual(mine.data.rejected.map(a => [a.id, a.decisionNote]), [[requestId, 'Messe in dieser Woche']]);
    // Im Kalender taucht er nicht mehr auf und blockiert keinen neuen Eintrag
    const cal = await c.lead.get('/api/calendar?from=2027-02-01&to=2027-02-28');
    assert.equal(cal.data.absences.some(a => a.id === requestId), false);
    const again = await c.anna.post('/api/absences/preview', vacation('2027-02-01', '2027-02-05'));
    assert.equal(again.data.error, null);
    // Geändert und gespeichert ist er wieder ein Antrag
    const resubmitted = await c.anna.patch(`/api/absences/${requestId}`, { start: '2027-02-15', end: '2027-02-16' });
    assert.equal(resubmitted.data.absence.status, 'pending');
    assert.equal((await c.anna.get('/api/me/overview?year=2027')).data.quota.free, 28);
  });

  test('wird die Genehmigung abgeschaltet, gelten offene Anträge als eingetragen', async () => {
    const r = await c.admin.patch('/api/admin/settings', { rules: { approval: false } });
    assert.equal(r.data.rules.approval, false);
    const mine = await c.anna.get('/api/me/overview?year=2027');
    assert.equal(mine.data.absences.find(a => a.id === requestId).status, 'approved');
    assert.equal((await c.lead.get(`/api/departments/${ids.sales}/overview`)).data.requests.length, 0);
  });
});

describe('Übertrag von Resturlaub', () => {
  let env;
  let c;
  let p;

  const quotaOf = async (client, year) => (await client.get(`/api/me/overview?year=${year}`)).data.quota;
  const carryover = values => c.admin.patch('/api/admin/settings', { rules: { carryover: values } });

  before(async () => {
    env = await createTestEnv({ today: '2026-12-02' });
    ({ clients: c, people: p } = await seedCompany(env));
  });

  test('eingeschaltet geht der Resturlaub bis zur Obergrenze ins Folgejahr, beginnend mit dem laufenden Jahr', async () => {
    assert.equal((await quotaOf(c.ben, 2027)).total, 30);
    const r = await carryover({ enabled: true, maxDays: 5, expiry: '03-31' });
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.rules.carryover, { enabled: true, maxDays: 5, expiry: '03-31', firstYear: 2026 });
    const q = await quotaOf(c.ben, 2027);
    assert.deepEqual([q.carry, q.total, q.free, q.carryUntil], [5, 35, 35, '2027-03-31']);
    // Das laufende Jahr erhält nichts aus dem Vorjahr
    assert.equal((await quotaOf(c.ben, 2026)).carry, 0);
    assert.deepEqual((await c.ben.get('/api/me')).data.app.carryover, { maxDays: 5, expiry: '03-31', firstYear: 2026 });
  });

  test('der Übertrag wird zuerst verbraucht und gilt nur bis zum Verfallstag', async () => {
    // Carl: 2026 bleiben 6 Tage, 2027 hat er 2 Tage Anspruch und 5 Tage Übertrag
    await c.admin.put(`/api/users/${p.carl}/entitlement`, { year: 2026, days: 30, correction: -24 });
    await c.admin.put(`/api/users/${p.carl}/entitlement`, { year: 2027, days: 2 });
    assert.deepEqual([(await quotaOf(c.carl, 2027)).carry, (await quotaOf(c.carl, 2027)).free], [5, 7]);

    // Nach dem 31.3. zählt nur der eigene Anspruch
    const late = await c.carl.post('/api/absences/preview', vacation('2027-04-05', '2027-04-09'));
    assert.equal(late.data.error.code, 'quota_exceeded');
    assert.deepEqual(late.data.error.details, { year: 2027, missing: 3 });
    // Bis zum 31.3. deckt der Übertrag die fünf Tage
    const early = await c.carl.post('/api/absences', vacation('2027-02-01', '2027-02-05'));
    assert.equal(early.status, 201);
    const q = await quotaOf(c.carl, 2027);
    assert.deepEqual([q.free, q.carryLeft], [2, 0]);
  });

  test('Urlaub im alten Jahr darf den schon verplanten Übertrag nicht aufzehren', async () => {
    // Vier Tage im Dezember 2026 ließen nur zwei Tage Übertrag übrig, verplant sind aber fünf
    const r = await c.carl.post('/api/absences', vacation('2026-12-07', '2026-12-10'));
    assert.equal(r.status, 422);
    assert.deepEqual(r.data.error.details, { year: 2027, missing: 1 });
    // Ein Tag geht: Der Übertrag bleibt bei fünf
    assert.equal((await c.carl.post('/api/absences', vacation('2026-12-07', '2026-12-07'))).status, 201);
  });

  test('ohne Verfallstag und ohne Obergrenze steht der ganze Resturlaub das ganze Folgejahr bereit', async () => {
    await carryover({ maxDays: null, expiry: '' });
    const q = await quotaOf(c.ben, 2027);
    assert.deepEqual([q.carry, q.total, q.carryUntil], [30, 60, null]);
    const r = await c.ben.post('/api/absences/preview', vacation('2027-10-04', '2027-10-08'));
    assert.equal(r.data.error, null);
    assert.deepEqual(r.data.quota, [{ year: 2027, before: 60, after: 55 }]);
    // Ohne Verfall trägt sich der Rest Jahr für Jahr weiter
    assert.equal((await quotaOf(c.ben, 2028)).carry, 60);
  });

  test('das erste Jahr des Übertrags ist einstellbar; der 29.2. ist kein Verfallstag', async () => {
    await carryover({ maxDays: 5, expiry: '03-31', firstYear: 2027 });
    assert.equal((await quotaOf(c.ben, 2027)).carry, 0);
    assert.equal((await quotaOf(c.ben, 2028)).carry, 5);
    assert.equal((await carryover({ expiry: '02-29' })).status, 400);
    assert.equal((await carryover({ expiry: '31.03.' })).status, 400);
  });

  test('ausgeschaltet beginnt jedes Jahr wieder mit dem vollen Anspruch', async () => {
    await carryover({ enabled: false });
    const q = await quotaOf(c.ben, 2028);
    assert.deepEqual([q.carry, q.total], [0, 30]);
  });

  test('nach dem Verfallstag ist der ungenutzte Übertrag verfallen', async () => {
    const later = await createTestEnv({ today: '2027-04-15' });
    const seeded = await seedCompany(later);
    // Die Konten bestehen in diesem Test schon seit 2026
    await later.db.query("UPDATE users SET created_at = '2026-01-10'");
    await seeded.clients.admin.patch('/api/admin/settings', { rules: { carryover: { enabled: true, maxDays: 5, expiry: '03-31', firstYear: 2026 } } });
    const q = (await seeded.clients.ben.get('/api/me/overview?year=2027')).data.quota;
    assert.deepEqual([q.carry, q.carryExpired, q.carryLeft, q.total, q.free], [5, 5, 0, 30, 30]);
  });
});
