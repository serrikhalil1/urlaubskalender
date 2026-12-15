// Abwesenheiten: Tageszählung, Kontingent, Überschneidung, Sperre, Mindestbesetzung, Sichtbarkeit.
// „Heute“ ist in diesen Tests Mittwoch, der 2.12.2026.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { createTestEnv, seedCompany, shutdown } from './helpers.js';

let env;
let c; // angemeldete Clients
let p; // Benutzer-IDs
let ids;

before(async () => {
  env = await createTestEnv({ today: '2026-12-02' });
  ({ clients: c, people: p, ids } = await seedCompany(env));
});
after(shutdown);

const vacation = (start, end, extra = {}) => ({ type: 'vacation', start, end, ...extra });

describe('Tageszählung', () => {
  test('Wochenenden und Feiertage werden nicht abgezogen', async () => {
    // Do 17.12. bis Mo 28.12.2026: 12 Kalendertage, 4 Wochenendtage, 25.12. Feiertag (26.12. ist Samstag)
    const r = await c.anna.post('/api/absences/preview', vacation('2026-12-17', '2026-12-28'));
    assert.equal(r.status, 200);
    assert.deepEqual({ ...r.data.counts, holidays: r.data.counts.holidays.length }, { calendar: 12, weekend: 4, holidays: 1, companyHoliday: 0, half: 0, counted: 7 });
    assert.equal(r.data.error, null);
    assert.deepEqual(r.data.quota, [{ year: 2026, before: 30, after: 23 }]);
  });

  test('halbe Tage zählen 0,5', async () => {
    const r = await c.anna.post('/api/absences/preview', vacation('2026-12-07', '2026-12-08', { startHalf: true, endHalf: true }));
    assert.equal(r.data.counts.counted, 1);
    assert.equal(r.data.counts.half, 1);
  });

  test('Feiertage richten sich nach dem Standort', async () => {
    // 6.1.2027 (Heilige Drei Könige) ist in Baden-Württemberg Feiertag, in Hamburg nicht
    const anna = await c.anna.post('/api/absences/preview', vacation('2027-01-04', '2027-01-08'));
    const ben = await c.ben.post('/api/absences/preview', vacation('2027-01-04', '2027-01-08'));
    assert.equal(anna.data.counts.counted, 4);
    assert.equal(anna.data.counts.holidays[0].key, 'epiphany');
    assert.equal(ben.data.counts.counted, 5);
  });

  test('ein Zeitraum über den Jahreswechsel wird je Jahr gezählt', async () => {
    const r = await c.anna.post('/api/absences/preview', vacation('2026-12-30', '2027-01-05'));
    // 2026: 30.12., 31.12. = 2 Tage; 2027: 4.1., 5.1. = 2 Tage (1.1. Feiertag, 2./3.1. Wochenende)
    assert.deepEqual(r.data.quota, [
      { year: 2026, before: 30, after: 28 },
      { year: 2027, before: 30, after: 28 }
    ]);
  });
});

describe('Eintragen ohne Genehmigung', () => {
  let absenceId;

  test('ein Eintrag gilt sofort und erscheint im eigenen Konto', async () => {
    const r = await c.anna.post('/api/absences', vacation('2026-12-21', '2026-12-23'));
    assert.equal(r.status, 201);
    assert.equal(r.data.days, 3);
    absenceId = r.data.absence.id;
    const o = await c.anna.get('/api/me/overview?year=2026');
    assert.equal(o.data.quota.planned, 3);
    assert.equal(o.data.quota.free, 27);
  });

  test('überschneidende Einträge werden abgelehnt, halbe Tage dürfen sich einen Tag teilen', async () => {
    const clash = await c.anna.post('/api/absences', { type: 'homeoffice', start: '2026-12-23', end: '2026-12-24' });
    assert.equal(clash.status, 409);
    assert.equal(clash.data.error.code, 'overlap');
    const am = await c.anna.post('/api/absences', vacation('2026-12-10', '2026-12-10', { endHalf: true }));
    const pm = await c.anna.post('/api/absences', { type: 'homeoffice', start: '2026-12-10', end: '2026-12-10', startHalf: true });
    assert.equal(am.status, 201);
    assert.equal(pm.status, 201);
  });

  test('ändern und stornieren', async () => {
    const upd = await c.anna.patch(`/api/absences/${absenceId}`, { end: '2026-12-22' });
    assert.equal(upd.status, 200);
    assert.equal(upd.data.days, 2);
    const del = await c.anna.del(`/api/absences/${absenceId}`);
    assert.equal(del.status, 200);
    const o = await c.anna.get('/api/me/overview?year=2026');
    assert.equal(o.data.quota.planned, 0.5);
  });

  test('fremde Einträge darf nur die Teamleitung der Abteilung oder der Haupt-Admin ändern', async () => {
    const mine = await c.anna.post('/api/absences', vacation('2026-11-16', '2026-11-17'));
    const id = mine.data.absence.id;
    assert.equal((await c.ben.patch(`/api/absences/${id}`, { end: '2026-11-16' })).status, 403);
    assert.equal((await c.carl.del(`/api/absences/${id}`)).status, 403);
    assert.equal((await c.ben.post('/api/absences', { userId: p.anna, type: 'absent', start: '2026-11-30', end: '2026-11-30' })).status, 403);
    assert.equal((await c.lead.patch(`/api/absences/${id}`, { end: '2026-11-16' })).status, 200);
    assert.equal((await c.admin.del(`/api/absences/${id}`)).status, 200);
    // Teamleitung trägt für Mitarbeiter ein
    const unplanned = await c.lead.post('/api/absences', { userId: p.anna, type: 'absent', start: '2026-11-30', end: '2026-11-30' });
    assert.equal(unplanned.status, 201);
    // Teamleitung einer anderen Abteilung darf das nicht
    assert.equal((await c.lead.post('/api/absences', { userId: p.carl, type: 'absent', start: '2026-11-30', end: '2026-11-30' })).status, 403);
  });
});

describe('Kontingent', () => {
  test('das Kontingent lässt sich nicht überziehen, auch nicht durch die Teamleitung', async () => {
    await c.lead.put(`/api/users/${p.ben}/entitlement`, { year: 2026, days: 2, correction: 0 });
    const tooMuch = await c.ben.post('/api/absences', vacation('2026-12-14', '2026-12-16'));
    assert.equal(tooMuch.status, 422);
    assert.equal(tooMuch.data.error.code, 'quota_exceeded');
    assert.equal(tooMuch.data.error.details.missing, 1);
    const ok = await c.ben.post('/api/absences', vacation('2026-12-14', '2026-12-15'));
    assert.equal(ok.status, 201);
    const byLead = await c.lead.post('/api/absences', { userId: p.ben, ...vacation('2026-12-16', '2026-12-16') });
    assert.equal(byLead.status, 422);
    assert.equal(byLead.data.error.code, 'quota_exceeded');
    // Erst mit höherem Anspruch geht der Eintrag durch
    await c.lead.put(`/api/users/${p.ben}/entitlement`, { year: 2026, days: 3, correction: 0 });
    assert.equal((await c.lead.post('/api/absences', { userId: p.ben, ...vacation('2026-12-16', '2026-12-16') })).status, 201);
    // andere Arten zählen nicht aufs Kontingent
    assert.equal((await c.ben.post('/api/absences', { type: 'homeoffice', start: '2026-12-17', end: '2026-12-18' })).status, 201);
  });

  test('jeder trägt seinen eigenen Jahresanspruch ein (z. B. Teilzeit), aber nicht unter den verplanten Urlaub', async () => {
    const before = (await c.carl.get('/api/me/overview?year=2027')).data.quota;
    // ab Werk gesperrt, bis der Haupt-Admin es freigibt
    assert.equal((await c.carl.put('/api/me/entitlement', { year: 2027, days: 18 })).status, 403);
    assert.equal((await c.carl.get('/api/me')).data.app.selfEntitlement, false);
    assert.equal((await c.admin.patch('/api/admin/settings', { defaults: { selfEntitlement: true } })).status, 200);
    const r = await c.carl.put('/api/me/entitlement', { year: 2027, days: 18 });
    assert.deepEqual([r.status, r.data.quota.entitlement, r.data.quota.total], [200, 18, 18 + before.correction]);
    // gilt auch im Folgejahr, vergangene Jahre lassen sich nicht ändern
    assert.equal((await c.carl.get('/api/me/overview?year=2028')).data.quota.entitlement, 18);
    assert.equal((await c.carl.put('/api/me/entitlement', { year: 2025, days: 40 })).status, 400);
    // ein Anspruch unter dem bereits verplanten Urlaub wird abgelehnt
    assert.equal((await c.carl.post('/api/absences', vacation('2028-03-06', '2028-03-10'))).status, 201);
    const tooLow = await c.carl.put('/api/me/entitlement', { year: 2028, days: 3 });
    assert.deepEqual([tooLow.status, tooLow.data.error.code], [422, 'quota_exceeded']);
    assert.equal((await c.carl.get('/api/me/overview?year=2028')).data.quota.entitlement, 18);
    await c.carl.put('/api/me/entitlement', { year: 2027, days: before.entitlement });
  });

  test('ohne eigenen Eintrag gilt der Anspruch des Vorjahres weiter, die Korrektur nicht', async () => {
    await c.lead.put(`/api/users/${p.anna}/entitlement`, { year: 2026, days: 28, correction: 2, note: 'Sonderregelung' });
    const y26 = await c.anna.get('/api/me/overview?year=2026');
    const y27 = await c.anna.get('/api/me/overview?year=2027');
    assert.equal(y26.data.quota.total, 30);
    assert.equal(y27.data.quota.entitlement, 28);
    assert.equal(y27.data.quota.correction, 0);
  });

  test('kein Übertrag: das Konto des Folgejahres beginnt mit dem vollen Anspruch', async () => {
    const y27 = await c.ben.get('/api/me/overview?year=2027');
    assert.equal(y27.data.quota.taken, 0);
    assert.equal(y27.data.quota.free, y27.data.quota.total);
  });
});

describe('Urlaubssperre', () => {
  test('sperrt Urlaub für Mitarbeiter, nicht für die Teamleitung und nicht für andere Arten', async () => {
    const block = await c.lead.post('/api/blocks', { name: 'Jahresabschluss', start: '2027-02-08', end: '2027-02-12', departmentId: ids.sales });
    assert.equal(block.status, 201);
    const blocked = await c.anna.post('/api/absences', vacation('2027-02-11', '2027-02-15'));
    assert.equal(blocked.status, 422);
    assert.equal(blocked.data.error.code, 'blocked');
    assert.equal((await c.anna.post('/api/absences', { type: 'absent', start: '2027-02-11', end: '2027-02-11' })).status, 201);
    // andere Abteilung ist nicht betroffen
    assert.equal((await c.carl.post('/api/absences', vacation('2027-02-11', '2027-02-12'))).status, 201);
    const byLead = await c.lead.post('/api/absences', { userId: p.anna, ...vacation('2027-02-09', '2027-02-09') });
    assert.equal(byLead.status, 201);
    assert.equal(byLead.data.warnings[0].code, 'block');
  });

  test('firmenweite Sperren darf nur der Haupt-Admin anlegen', async () => {
    assert.equal((await c.lead.post('/api/blocks', { name: 'Inventur', start: '2027-03-01', end: '2027-03-02', departmentId: null })).status, 403);
    assert.equal((await c.anna.post('/api/blocks', { name: 'x', start: '2027-03-01', end: '2027-03-02', departmentId: ids.sales })).status, 403);
    assert.equal((await c.admin.post('/api/blocks', { name: 'Inventur', start: '2027-03-01', end: '2027-03-02', departmentId: null })).status, 201);
    assert.equal((await c.carl.post('/api/absences', vacation('2027-03-02', '2027-03-03'))).status, 422);
  });
});

describe('Betriebsferien', () => {
  test('zählen als Urlaubstage; als „abwesend“ eingetragene Tage in dieser Zeit werden nicht angerechnet', async () => {
    const before26 = (await c.carl.get('/api/me/overview?year=2026')).data.quota;
    const r = await c.admin.post('/api/company-holidays', { name: 'Jahreswechsel', start: '2026-12-28', end: '2026-12-31', departmentId: null });
    assert.equal(r.status, 201);
    let q = (await c.carl.get('/api/me/overview?year=2026')).data.quota;
    assert.equal(q.companyDays, 4);
    assert.equal(q.free, before26.free - 4);
    // eigener Urlaub über die Betriebsferien hinweg zählt diese Tage nicht doppelt
    const pre = await c.carl.post('/api/absences/preview', vacation('2026-12-21', '2026-12-31'));
    assert.equal(pre.data.counts.companyHoliday, 4);
    assert.equal(pre.data.counts.counted, 4); // 21.–24.12.
    // „abwesend“ (z. B. krank) an einem Tag der Betriebsferien
    assert.equal((await c.carl.post('/api/absences', { type: 'absent', start: '2026-12-29', end: '2026-12-29' })).status, 201);
    q = (await c.carl.get('/api/me/overview?year=2026')).data.quota;
    assert.equal(q.companyDays, 3);
  });

  test('Teamleitung legt Betriebsferien nur für die eigene Abteilung an', async () => {
    assert.equal((await c.lead.post('/api/company-holidays', { name: 'Brückentag', start: '2027-05-07', end: '2027-05-07', departmentId: ids.dev })).status, 403);
    assert.equal((await c.lead.post('/api/company-holidays', { name: 'Brückentag', start: '2027-05-07', end: '2027-05-07', departmentId: ids.sales })).status, 201);
    const anna = (await c.anna.get('/api/me/overview?year=2027')).data;
    const carl = (await c.carl.get('/api/me/overview?year=2027')).data;
    assert.equal(anna.companyHolidays.some(x => x.name === 'Brückentag' && x.days === 1), true);
    assert.equal(carl.companyHolidays.some(x => x.name === 'Brückentag'), false);
  });
});

describe('Mindestbesetzung', () => {
  test('warnt beim Eintragen, verhindert den Eintrag aber nicht; Homeoffice zählt als anwesend', async () => {
    // Vertrieb: 3 Personen (Lena, Anna, Ben), mindestens 2 anwesend
    assert.equal((await c.lead.post('/api/absences', vacation('2027-04-12', '2027-04-13'))).status, 201);
    const ho = await c.anna.post('/api/absences/preview', { type: 'homeoffice', start: '2027-04-12', end: '2027-04-12' });
    assert.equal(ho.data.warnings.length, 0);
    const second = await c.anna.post('/api/absences', vacation('2027-04-13', '2027-04-14'));
    assert.equal(second.status, 201);
    const w = second.data.warnings.find(x => x.code === 'staffing');
    assert.deepEqual({ dates: w.dates, present: w.present, min: w.min }, { dates: ['2027-04-13'], present: 1, min: 2 });
    // Die Teamleitung sieht die unterbesetzten Tage im Kalender, Mitarbeiter nicht
    const leadCal = await c.lead.get('/api/calendar?from=2027-04-01&to=2027-04-30');
    const annaCal = await c.anna.get('/api/calendar?from=2027-04-01&to=2027-04-30');
    assert.deepEqual(leadCal.data.understaffed[ids.sales], { '2027-04-13': 1 });
    assert.deepEqual(annaCal.data.understaffed, {});
  });
});

describe('Sichtbarkeit', () => {
  const find = (cal, userId, start) => cal.data.absences.find(a => a.userId === userId && a.start === start);

  test('jeder bestimmt je Eintrag, ob Abteilung und übrige Firma ihn öffentlich oder privat sehen', async () => {
    const mk = (start, visDept, visCompany) => c.anna.post('/api/absences', { type: 'special_leave', start, end: start, visDept, visCompany });
    assert.equal((await mk('2027-06-01', 'type', 'type')).status, 201);
    assert.equal((await mk('2027-06-02', 'type', 'busy')).status, 201);
    assert.equal((await mk('2027-06-03', 'busy', 'busy')).status, 201);
    // Die frühere Stufe „nichts“ gibt es nicht mehr
    assert.equal((await mk('2027-06-04', 'hidden', 'hidden')).status, 400);
    const q = '/api/calendar?from=2027-06-01&to=2027-06-30';
    const [ben, carl, lead, admin, anna] = await Promise.all([c.ben.get(q), c.carl.get(q), c.lead.get(q), c.admin.get(q), c.anna.get(q)]);

    // Kollege derselben Abteilung
    assert.equal(find(ben, p.anna, '2027-06-01').type, 'special_leave');
    assert.equal(find(ben, p.anna, '2027-06-02').type, 'special_leave');
    assert.equal(find(ben, p.anna, '2027-06-03').type, 'busy');
    // andere Abteilung
    assert.equal(find(carl, p.anna, '2027-06-01').type, 'special_leave');
    assert.equal(find(carl, p.anna, '2027-06-02').type, 'busy');
    assert.equal(find(carl, p.anna, '2027-06-03').type, 'busy');
    // Teamleitung, Haupt-Admin und man selbst sehen alles
    for (const cal of [lead, admin, anna]) {
      assert.equal(find(cal, p.anna, '2027-06-03').type, 'special_leave');
      assert.equal(find(cal, p.anna, '2027-06-03').full, true);
    }
    // Wer nicht voll sehen darf, erfährt weder die Einstellung noch die Tageszahl
    assert.equal('visDept' in find(ben, p.anna, '2027-06-03'), false);
    assert.equal('days' in find(ben, p.anna, '2027-06-01'), false);
  });

  test('die neutrale Art „abwesend“ nennt keinen Grund und sieht für Kollegen aus wie ein privater Eintrag', async () => {
    // Die frühere Art „Krankheit“ gibt es nicht mehr
    assert.equal((await c.anna.post('/api/absences', { type: 'sick', start: '2027-08-02', end: '2027-08-03' })).status, 400);
    const made = await c.anna.post('/api/absences', { type: 'absent', start: '2027-08-02', end: '2027-08-03', visDept: 'type', visCompany: 'type' });
    assert.deepEqual([made.status, made.data.absence.type, made.data.absence.visDept, made.data.absence.visCompany], [201, 'absent', 'busy', 'busy']);
    const priv = await c.anna.post('/api/absences', { type: 'homeoffice', start: '2027-08-09', end: '2027-08-09', visDept: 'busy', visCompany: 'busy' });
    assert.equal(priv.status, 201);
    const id = made.data.absence.id;
    const q = '/api/calendar?from=2027-08-01&to=2027-08-31';
    const [ben, carl, lead, admin, anna] = await Promise.all([c.ben.get(q), c.carl.get(q), c.lead.get(q), c.admin.get(q), c.anna.get(q)]);
    // Kollegen können „abwesend“ nicht von einem privat gestellten Eintrag unterscheiden
    for (const cal of [ben, carl]) {
      const [x, y] = [find(cal, p.anna, '2027-08-02'), find(cal, p.anna, '2027-08-09')];
      assert.deepEqual([x.type, y.type], ['busy', 'busy']);
      assert.deepEqual(Object.keys(x).sort(), Object.keys(y).sort());
    }
    // Wer verwaltet, sieht und ändert den Eintrag wie jeden anderen – darin steht nur „abwesend“
    for (const cal of [lead, admin, anna]) assert.deepEqual([find(cal, p.anna, '2027-08-02').type, find(cal, p.anna, '2027-08-02').full], ['absent', true]);
    assert.equal((await c.ben.patch(`/api/absences/${id}`, { end: '2027-08-04' })).status, 403);
    assert.equal((await c.lead.patch(`/api/absences/${id}`, { end: '2027-08-04' })).data.absence.end, '2027-08-04');
    assert.equal((await c.admin.del(`/api/absences/${priv.data.absence.id}`)).status, 200);
    assert.equal((await c.admin.del(`/api/absences/${id}`)).status, 200);
  });

  test('Krank-Markierung und Notiz sieht nur die Person selbst; sie hinterlassen nirgends eine Spur', async () => {
    const q = '/api/calendar?from=2027-11-01&to=2027-11-30';
    const everything = async () =>
      JSON.stringify([
        (await c.lead.get(q)).data,
        (await c.admin.get(q)).data,
        (await c.ben.get(q)).data,
        (await c.admin.get('/api/admin/log')).data,
        (await c.lead.get(`/api/departments/${ids.sales}/overview?year=2027`)).data,
        (await c.lead.get(`/api/departments/${ids.sales}/log`)).data
      ]);
    const count = async sql => (await env.db.one(`SELECT count(*)::int AS n FROM ${sql}`)).n;
    const mark = async id => (await env.db.one('SELECT marked_sick FROM absences WHERE id = $1', [id])).marked_sick;
    // ab Werk aus: die Markierung wird weder angenommen noch geliefert
    const off = await c.anna.post('/api/absences', { type: 'absent', start: '2027-11-02', end: '2027-11-03', sick: true, note: 'Nina krank' });
    assert.equal(off.status, 201);
    assert.equal('sick' in off.data.absence, false);
    assert.equal('note' in off.data.absence, false);
    assert.equal((await env.db.one('SELECT own_note FROM absences WHERE id = $1', [off.data.absence.id])).own_note, '');
    const id = off.data.absence.id;
    assert.equal(await mark(id), false);
    assert.equal('sickDays' in (await c.anna.get('/api/me/overview?year=2027')).data, false);
    assert.equal((await c.anna.get('/api/me')).data.app.sickMark, false);

    assert.equal((await c.lead.patch('/api/admin/settings', { defaults: { sickMark: true } })).status, 403);
    assert.equal((await c.admin.patch('/api/admin/settings', { defaults: { sickMark: true } })).status, 200);
    const before = await everything();
    const [logs, mails] = [await count('audit_log'), await count('mail_outbox')];
    const stamp = (await env.db.one('SELECT updated_at::text AS t FROM absences WHERE id = $1', [id])).t;

    // Die Person markiert ihren Eintrag: für sie sichtbar, mit Tageszahl in der eigenen Übersicht
    const marked = await c.anna.patch(`/api/absences/${id}`, { sick: true, note: '  Nina krank <b>&  ' });
    assert.deepEqual([marked.status, marked.data.absence.sick, marked.data.absence.note], [200, true, 'Nina krank <b>&']);
    assert.equal(find(await c.anna.get(q), p.anna, '2027-11-02').sick, true);
    assert.equal(find(await c.anna.get(q), p.anna, '2027-11-02').note, 'Nina krank <b>&');
    assert.equal((await c.anna.patch(`/api/absences/${id}`, { note: 'x'.repeat(201) })).status, 400);
    const mine = (await c.anna.get('/api/me/overview?year=2027')).data;
    assert.deepEqual([mine.sickDays, mine.absences.find(a => a.id === id).sick, mine.absences.find(a => a.id === id).note], [2, true, 'Nina krank <b>&']);

    // Für alle anderen hat sich nichts verändert: Kalender, Protokolle, Abteilungsübersicht, E-Mails, Änderungszeit
    assert.equal(await everything(), before);
    assert.deepEqual([await count('audit_log'), await count('mail_outbox')], [logs, mails]);
    assert.equal((await env.db.one('SELECT updated_at::text AS t FROM absences WHERE id = $1', [id])).t, stamp);
    for (const who of [c.lead, c.admin, c.ben]) {
      const seen = find(await who.get(q), p.anna, '2027-11-02');
      assert.deepEqual(['sick' in seen, 'note' in seen], [false, false]);
    }
    assert.equal((await everything()).includes('Nina krank'), false);

    // Die Leitung kann die Markierung weder setzen noch löschen; ihre Änderungen lassen sie unberührt
    const byLead = await c.lead.patch(`/api/absences/${id}`, { end: '2027-11-04', sick: false, note: 'von der Leitung' });
    assert.deepEqual([byLead.status, 'sick' in byLead.data.absence, 'note' in byLead.data.absence], [200, false, false]);
    assert.equal(await mark(id), true);
    assert.equal((await env.db.one('SELECT own_note FROM absences WHERE id = $1', [id])).own_note, 'Nina krank <b>&');
    const forOther = await c.lead.post('/api/absences', { userId: p.ben, type: 'absent', start: '2027-11-08', end: '2027-11-08', sick: true, note: 'fremd' });
    assert.equal(await mark(forOther.data.absence.id), false);
    assert.equal((await env.db.one('SELECT own_note FROM absences WHERE id = $1', [forOther.data.absence.id])).own_note, '');
    // Bei jeder anderen Art entfällt die Markierung, die Notiz bleibt
    await c.anna.patch(`/api/absences/${id}`, { type: 'homeoffice' });
    assert.equal(await mark(id), false);
    assert.equal((await env.db.one('SELECT own_note FROM absences WHERE id = $1', [id])).own_note, 'Nina krank <b>&');

    // Beim Abschalten verschwinden alle Markierungen und Notizen
    await c.anna.patch(`/api/absences/${id}`, { type: 'absent', sick: true });
    assert.equal(await count('absences WHERE marked_sick'), 1);
    assert.equal((await c.admin.patch('/api/admin/settings', { defaults: { sickMark: false } })).status, 200);
    assert.equal(await count("absences WHERE marked_sick OR own_note <> ''"), 0);
    assert.equal((await c.anna.del(`/api/absences/${id}`)).status, 200);
    assert.equal((await c.lead.del(`/api/absences/${forOther.data.absence.id}`)).status, 200);
  });

  test('die Standard-Sichtbarkeit aus dem Profil gilt für neue Einträge', async () => {
    assert.equal((await c.carl.patch('/api/me', { visDept: 'hidden' })).status, 400);
    assert.equal((await c.carl.patch('/api/me', { visDept: 'type', visCompany: 'busy' })).status, 200);
    const r = await c.carl.post('/api/absences', vacation('2027-07-05', '2027-07-06'));
    assert.equal(r.data.absence.visDept, 'type');
    assert.equal(r.data.absence.visCompany, 'busy');
    const cal = await c.anna.get('/api/calendar?from=2027-07-01&to=2027-07-31');
    assert.equal(find(cal, p.carl, '2027-07-05').type, 'busy');
  });

  test('Abteilungen derselben Gruppe sehen einander wie die eigene Abteilung', async () => {
    const q = '/api/calendar?from=2027-10-01&to=2027-10-31';
    const mk = (start, type) => c.anna.post('/api/absences', { type, start, end: start, visDept: 'type', visCompany: 'busy' });
    assert.equal((await mk('2027-10-04', 'vacation')).status, 201);
    assert.equal((await mk('2027-10-05', 'absent')).status, 201);
    // ohne Gruppe: Carl (andere Abteilung) sieht nur „abwesend“
    assert.equal(find(await c.carl.get(q), p.anna, '2027-10-04').type, 'busy');
    const everyone = (await c.carl.get(q)).data.people.length;
    // Nur der Haupt-Admin verwaltet Gruppen
    assert.equal((await c.lead.post('/api/admin/groups', { name: '3. OG' })).status, 403);
    const g = await c.admin.post('/api/admin/groups', { name: '3. OG', departments: [ids.sales, ids.dev] });
    assert.equal(g.status, 201);
    assert.equal((await c.admin.post('/api/admin/groups', { name: '3. og' })).status, 409);
    const list = await c.admin.get('/api/admin/groups');
    assert.deepEqual(list.data.groups.map(x => [x.name, x.departments.length]), [['3. OG', 2]]);
    // mit Gruppe: die Art ist sichtbar, „abwesend“ bleibt ohne Grund, voller Zugriff entsteht nicht
    const cal = await c.carl.get(q);
    assert.equal(find(cal, p.anna, '2027-10-04').type, 'vacation');
    assert.equal('full' in find(cal, p.anna, '2027-10-04'), false);
    assert.equal(find(cal, p.anna, '2027-10-05').type, 'busy');
    assert.equal((await c.anna.get('/api/me')).data.user.groupName, '3. OG');
    // Eine Abteilung gehört zu höchstens einer Gruppe. Getrennte Gruppen sehen einander gar nicht mehr –
    // weder Personen noch Einträge noch die Abteilung; Haupt-Admin und man selbst bleiben unberührt.
    const other = await c.admin.post('/api/admin/groups', { name: '4. OG', departments: [ids.dev] });
    const apart = await c.carl.get(q);
    assert.equal(find(apart, p.anna, '2027-10-04'), undefined);
    assert.equal(apart.data.people.some(x => x.id === p.anna), false);
    assert.equal(apart.data.people.some(x => x.id === p.carl), true);
    assert.equal(apart.data.departments.some(x => x.id === ids.sales), false);
    assert.equal((await c.carl.get('/api/people')).data.people.some(x => x.id === p.anna), false);
    assert.equal((await c.admin.get(q)).data.people.length, everyone);
    assert.equal(find(await c.anna.get(q), p.anna, '2027-10-04').type, 'vacation');
    assert.equal((await c.admin.del(`/api/admin/groups/${other.data.id}`)).status, 200);
    assert.equal((await c.admin.del(`/api/admin/groups/${g.data.id}`)).status, 200);
    assert.equal((await c.anna.get('/api/me')).data.user.groupName, null);
    // ohne Gruppen sieht wieder jeder jeden
    assert.equal((await c.carl.get(q)).data.people.length, everyone);
  });

  test('Resturlaub anderer sieht nur, wer sie verwaltet', async () => {
    const q = '/api/calendar?from=2026-12-01&to=2026-12-31';
    const [anna, lead, admin] = await Promise.all([c.anna.get(q), c.lead.get(q), c.admin.get(q)]);
    // Das eigene Kontingent sieht jeder, das der anderen nicht
    assert.deepEqual(anna.data.people.filter(x => 'rest' in x).map(x => x.id), [p.anna]);
    assert.equal(lead.data.people.filter(x => 'rest' in x).every(x => x.departmentId === ids.sales), true);
    assert.equal(lead.data.people.filter(x => 'rest' in x).length, 3);
    assert.equal(admin.data.people.every(x => 'rest' in x), true);
  });
});

describe('Vertretung', () => {
  test('nur Kollegen derselben Abteilung, im Kalender sichtbar', async () => {
    assert.equal((await c.anna.post('/api/absences', vacation('2027-08-02', '2027-08-03', { substituteId: p.carl }))).status, 400);
    const ok = await c.anna.post('/api/absences', vacation('2027-08-02', '2027-08-03', { substituteId: p.ben }));
    assert.equal(ok.status, 201);
    const cal = await c.carl.get('/api/calendar?from=2027-08-01&to=2027-08-31');
    assert.equal(cal.data.absences.find(a => a.userId === p.anna).substitute, 'Ben Berger');
  });
});
