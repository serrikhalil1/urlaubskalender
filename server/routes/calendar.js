// Kalenderdaten und Abwesenheiten (anlegen, ändern, stornieren, Vorschau).
import express from 'express';
import { absenceSnapshot, checkSubstitute, evaluateAbsence, normalizeAbsence, presentAbsence, statusFor } from '../absence-service.js';
import { eachDay, maxISO, minISO, yearOf } from '../dates.js';
import { check, fail, fullName } from '../http.js';
import { ABSENCE_COLS, USER_COLS, audit, canManageUser, loadAbsences, loadActiveUsers, loadBlocks, loadCompanyHolidays, loadDepartments, loadLocations, quotaPolicy, quotasFor } from '../repo.js';
import { countDays, groupByUser, inSight, makeContext, staffing, visibleLevel } from '../rules.js';
import { requireAuth } from '../sessions.js';

export function calendarRoutes(app) {
  const { db, settings, mailer } = app;
  const r = express.Router();

  // ---- Kalender: Personen, sichtbare Abwesenheiten, Feiertage, Sperren, Betriebsferien ----
  r.get('/calendar', requireAuth, async (req, res) => {
    const me = req.user;
    const { start: from, end: to } = check.range(req.query.from, req.query.to, { maxDays: 100 });
    const [users, leadRows, locations, departments, absences, s] = await Promise.all([
      loadActiveUsers(db),
      db.many('SELECT department_id, user_id FROM department_leads'),
      loadLocations(db),
      loadDepartments(db),
      loadAbsences(db, { from, to }),
      settings.get()
    ]);
    // Betriebsferien und Sperren auch für Einträge laden, die über den angezeigten Zeitraum hinausreichen
    let spanFrom = from;
    let spanTo = to;
    for (const a of absences) {
      spanFrom = minISO(spanFrom, a.start_date);
      spanTo = maxISO(spanTo, a.end_date);
    }
    const [companyHolidays, blocks] = await Promise.all([loadCompanyHolidays(db, spanFrom, spanTo), loadBlocks(db, from, to)]);
    const ctx = makeContext({ locations, companyHolidays, blocks });

    const userById = new Map(users.map(u => [u.id, u]));
    const managed = new Set(me.is_admin ? departments.map(d => d.id) : me.led);
    const manages = u => me.is_admin || (u.department_id != null && managed.has(u.department_id));

    const groupOf = new Map(departments.map(d => [d.id, d.group_id]));
    // Gruppen sind Sichtkreise: Personen außerhalb erscheinen gar nicht
    const sees = u => u.id === me.id || inSight(me, u.department_id, managed, groupOf);
    // Sperren und Betriebsferien: firmenweite immer, abteilungsbezogene nur im eigenen Sichtkreis
    const inCircle = x => x.department_id == null || inSight(me, x.department_id, managed, groupOf);
    const visible = [];
    for (const a of absences) {
      const owner = userById.get(a.user_id);
      if (!owner || !sees(owner)) continue;
      const level = visibleLevel(me, owner, a, managed, groupOf);
      if (!level) continue;
      const sub = a.substitute_id ? userById.get(a.substitute_id) : null;
      const item = {
        id: a.id,
        userId: a.user_id,
        // Die neutrale Art sieht für Kollegen aus wie jeder private Eintrag; nur wer verwaltet, sieht sie als solche
        type: level === 'busy' || (a.type === 'absent' && level !== 'full') ? 'busy' : a.type,
        start: a.start_date,
        end: a.end_date,
        startHalf: a.start_half,
        endHalf: a.end_half,
        // Die Vertretung bleibt auch bei „abwesend“ sichtbar: Sie sagt, an wen man sich wenden kann, nicht warum jemand fehlt
        substitute: sub ? fullName(sub) : null
      };
      // Beantragt, aber noch nicht genehmigt: nur zeigen, wo auch die Art sichtbar ist (sonst verriete es den Urlaub)
      if (a.status === 'pending' && level !== 'busy') item.pending = true;
      if (level === 'full') {
        Object.assign(item, { full: true, status: a.status, substituteId: a.substitute_id, visDept: a.vis_dept, visCompany: a.vis_company, days: countDays(a, owner, ctx).counted });
        // Die private Krank-Markierung geht nur an die Person selbst
        if (owner.id === me.id && s.defaults.sickMark) Object.assign(item, { sick: Boolean(a.marked_sick), note: a.own_note || '' });
      }
      visible.push(item);
    }

    // Feiertage je Standort im angezeigten Zeitraum (Schlüssel 0 = ohne Standort: nur bundesweite Feiertage)
    const holidays = {};
    const years = [...new Set([yearOf(from), yearOf(to)])];
    for (const locationId of [0, ...locations.map(l => l.id)]) {
      const map = {};
      for (const year of years) {
        for (const [date, key] of Object.entries(ctx.holidaysOf(locationId || null, year))) if (date >= from && date <= to) map[date] = key;
      }
      holidays[locationId] = map;
    }

    // Resturlaub für einen selbst und für Personen, die der Betrachter verwaltet
    const year = yearOf(from);
    const managedUsers = users.filter(u => u.id === me.id || manages(u));
    const quotas = await quotasFor(db, managedUsers, year, req.today, quotaPolicy(s));

    // Tage mit unterschrittener Mindestbesetzung, nur für verwaltete Abteilungen
    const byUser = groupByUser(absences);
    const understaffed = {};
    for (const d of departments) {
      if (!managed.has(d.id) || !d.min_staff) continue;
      const members = users.filter(u => u.department_id === d.id);
      const days = {};
      for (const date of eachDay(from, to)) {
        const st = staffing(members, byUser, date, ctx);
        if (st && st.present < d.min_staff) days[date] = st.present;
      }
      if (Object.keys(days).length) understaffed[d.id] = days;
    }

    res.json({
      from,
      to,
      today: req.today,
      quotaYear: year,
      departments: departments.filter(d => inSight(me, d.id, managed, groupOf)).map(d => ({
        id: d.id,
        name: d.name,
        leads: leadRows.filter(l => l.department_id === d.id && userById.has(l.user_id) && sees(userById.get(l.user_id))).map(l => l.user_id),
        ...(managed.has(d.id) ? { managed: true, minStaff: d.min_staff } : {})
      })),
      people: users.filter(sees).map(u => ({
        id: u.id,
        firstName: u.first_name,
        lastName: u.last_name,
        departmentId: u.department_id,
        locationId: u.location_id,
        ...(manages(u) ? { managed: true } : {}),
        ...(quotas.has(u.id) ? { rest: quotas.get(u.id).free } : {}),
        ...(manages(u) || u.id === me.id ? { visDept: u.vis_dept, visCompany: u.vis_company } : {})
      })),
      absences: visible,
      holidays,
      blocks: blocks.filter(inCircle).map(b => ({ id: b.id, name: b.name, start: b.start_date, end: b.end_date, departmentId: b.department_id })),
      companyHolidays: companyHolidays
        .filter(c => c.end_date >= from && c.start_date <= to && inCircle(c))
        .map(c => ({ id: c.id, name: c.name, start: c.start_date, end: c.end_date, departmentId: c.department_id })),
      understaffed
    });
  });

  // Personenliste für den Eintragen-Dialog („Für wen?“, Vertretung)
  r.get('/people', requireAuth, async (req, res) => {
    const me = req.user;
    const [users, departments] = await Promise.all([loadActiveUsers(db), loadDepartments(db)]);
    const manages = u => me.is_admin || (u.department_id != null && me.led.includes(u.department_id));
    const groupOf = new Map(departments.map(d => [d.id, d.group_id]));
    const managed = new Set(me.led);
    res.json({
      people: users
        .filter(u => u.id === me.id || inSight(me, u.department_id, managed, groupOf))
        .map(u => ({
        id: u.id,
        firstName: u.first_name,
        lastName: u.last_name,
        departmentId: u.department_id,
        locationId: u.location_id,
        ...(manages(u) ? { managed: true } : {}),
        ...(manages(u) || u.id === me.id ? { visDept: u.vis_dept, visCompany: u.vis_company } : {})
      }))
    });
  });

  // Feiertage eines Jahres je Standort (Schlüssel 0 = ohne Standort)
  r.get('/holidays', requireAuth, async (req, res) => {
    const year = check.int(req.query.year ?? yearOf(req.today), 'year', { min: 2000, max: 2100 });
    const locations = await loadLocations(db);
    const ctx = makeContext({ locations });
    const holidays = { 0: ctx.holidaysOf(null, year) };
    for (const l of locations) holidays[l.id] = ctx.holidaysOf(l.id, year);
    res.json({ year, holidays });
  });

  // ---- Abwesenheiten ----
  async function loadTarget(q, userId, lock = false) {
    const target = await q.one(`SELECT ${USER_COLS} FROM users u WHERE u.id = $1 AND u.active${lock ? ' FOR UPDATE OF u' : ''}`, [userId]);
    if (!target) fail(404, 'user_not_found');
    return target;
  }

  function assertMayEdit(actor, target) {
    if (target.id !== actor.id && !canManageUser(actor, target)) fail(403, 'forbidden');
  }

  /**
   * Private Krank-Markierung eines „abwesend“-Eintrags: Nur die Person selbst setzt sie, und nur wenn der Haupt-Admin
   * sie freigegeben hat. Ändert jemand anderes den Eintrag, bleibt sie unberührt; bei jeder anderen Art entfällt sie.
   */
  function markOf(body, entry, previous, own, s) {
    if (entry.type !== 'absent') return false;
    if (own && s.defaults.sickMark && 'sick' in body) return check.bool(body.sick, 'sick');
    return Boolean(previous?.marked_sick);
  }
  /** Private Notiz am eigenen Eintrag: gleiche Regeln wie die Krank-Markierung, aber für jede Art. */
  function noteOf(body, previous, own, s) {
    if (own && s.defaults.sickMark && 'note' in body) return check.optionalString(body.note, 'note', { max: 200 });
    return previous?.own_note || '';
  }
  const OTHER_FIELDS = ['type', 'start_date', 'end_date', 'start_half', 'end_half', 'substitute_id', 'vis_dept', 'vis_company'];

  function throwRuleError(error) {
    fail(error.code === 'overlap' ? 409 : 422, error.code, error.details);
  }

  /** Legt die Benachrichtigungen in die Warteschlange. Ein Fehler dabei darf den gespeicherten Eintrag nicht scheitern lassen. */
  async function notify(payload) {
    try {
      await mailer.notifyAbsence(payload);
    } catch (err) {
      console.error('Benachrichtigung:', err.message);
    }
  }

  // Vorschau für den Dialog: Tageszählung, Kontostand und Warnungen, ohne zu speichern
  r.post('/absences/preview', requireAuth, async (req, res) => {
    const actor = req.user;
    const b = req.body || {};
    const s = await settings.get();
    let previous = null;
    let target;
    if (b.id != null) {
      previous = await db.one(`SELECT ${ABSENCE_COLS} FROM absences a WHERE a.id = $1`, [check.id(b.id, 'id')]);
      if (!previous) fail(404, 'not_found');
      target = await loadTarget(db, previous.user_id);
    } else {
      target = await loadTarget(db, b.userId != null ? check.id(b.userId, 'userId') : actor.id);
    }
    assertMayEdit(actor, target);
    const entry = normalizeAbsence(b, previous || { user_id: target.id, vis_dept: target.vis_dept, vis_company: target.vis_company });
    const ev = await evaluateAbsence(db, { actor, target, entry, previous, today: req.today, policy: quotaPolicy(s) });
    res.json({
      counts: { calendar: ev.counts.calendar, weekend: ev.counts.weekend, holidays: ev.counts.holidays, companyHoliday: ev.counts.companyHoliday, half: ev.counts.half, counted: ev.counts.counted },
      quota: ev.quota,
      warnings: ev.warnings,
      error: ev.error,
      // ob der Eintrag so erst genehmigt werden muss
      status: statusFor(s.rules.approval, actor, target, entry, previous)
    });
  });

  r.post('/absences', requireAuth, async (req, res) => {
    const actor = req.user;
    const b = req.body || {};
    const s = await settings.get();
    const targetId = b.userId != null ? check.id(b.userId, 'userId') : actor.id;
    const out = await db.tx(async q => {
      // Sperrt die Benutzerzeile, damit zwei gleichzeitige Einträge nacheinander geprüft werden
      const target = await loadTarget(q, targetId, true);
      assertMayEdit(actor, target);
      const entry = normalizeAbsence(b, { user_id: target.id, vis_dept: target.vis_dept, vis_company: target.vis_company });
      const sub = await checkSubstitute(q, target, entry.substitute_id);
      const ev = await evaluateAbsence(q, { actor, target, entry, today: req.today, policy: quotaPolicy(s) });
      if (ev.error) throwRuleError(ev.error);
      const row = await q.one(
        `INSERT INTO absences AS a (user_id, type, start_date, end_date, start_half, end_half, substitute_id, vis_dept, vis_company, created_by, marked_sick, own_note, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING ${ABSENCE_COLS}`,
        [target.id, entry.type, entry.start_date, entry.end_date, entry.start_half, entry.end_half, entry.substitute_id, entry.vis_dept, entry.vis_company, actor.id, markOf(b, entry, null, actor.id === target.id, s), noteOf(b, null, actor.id === target.id, s), statusFor(s.rules.approval, actor, target, entry)]
      );
      await audit(q, actor, 'absence.create', { subject: target, departmentId: target.department_id, details: absenceSnapshot(row, ev.counts.counted) });
      return { row, target, ev, sub };
    });
    await notify({ action: out.row.status === 'pending' ? 'requested' : 'created', actor, target: out.target, absence: out.row, counted: out.ev.counts.counted, substituteName: out.sub ? fullName(out.sub) : null });
    res.status(201).json({ absence: presentAbsence(out.row, actor.id === out.target.id && Boolean(s.defaults.sickMark)), days: out.ev.counts.counted, quota: out.ev.quota, warnings: out.ev.warnings });
  });

  r.patch('/absences/:id', requireAuth, async (req, res) => {
    const actor = req.user;
    const id = check.id(req.params.id, 'id');
    const s = await settings.get();
    const out = await db.tx(async q => {
      const existing = await q.one('SELECT user_id FROM absences WHERE id = $1', [id]);
      if (!existing) fail(404, 'not_found');
      const target = await loadTarget(q, existing.user_id, true);
      assertMayEdit(actor, target);
      const previous = await q.one(`SELECT ${ABSENCE_COLS} FROM absences a WHERE a.id = $1 FOR UPDATE`, [id]);
      if (!previous) fail(404, 'not_found');
      const entry = normalizeAbsence(req.body || {}, previous);
      const mark = markOf(req.body || {}, entry, previous, actor.id === target.id, s);
      const note = noteOf(req.body || {}, previous, actor.id === target.id, s);
      // Haben sich nur die privaten Angaben geändert, soll das nirgends eine Spur hinterlassen (Protokoll, Benachrichtigung, Änderungszeit)
      const status = statusFor(s.rules.approval, actor, target, entry, previous);
      const changed = status !== previous.status || OTHER_FIELDS.some(k => String(entry[k] ?? '') !== String(previous[k] ?? ''));
      const sub = await checkSubstitute(q, target, entry.substitute_id);
      const ev = await evaluateAbsence(q, { actor, target, entry, previous, today: req.today, policy: quotaPolicy(s) });
      if (ev.error) throwRuleError(ev.error);
      const row = await q.one(
        `UPDATE absences AS a SET type = $2, start_date = $3, end_date = $4, start_half = $5, end_half = $6, substitute_id = $7,
           vis_dept = $8, vis_company = $9, marked_sick = $10, own_note = $12, updated_at = CASE WHEN $11 THEN now() ELSE a.updated_at END,
           status = $13, decided_by = CASE WHEN a.status = $13 THEN a.decided_by END, decided_at = CASE WHEN a.status = $13 THEN a.decided_at END,
           decision_note = CASE WHEN a.status = $13 THEN a.decision_note ELSE '' END
         WHERE a.id = $1 RETURNING ${ABSENCE_COLS}`,
        [id, entry.type, entry.start_date, entry.end_date, entry.start_half, entry.end_half, entry.substitute_id, entry.vis_dept, entry.vis_company, mark, changed, note, status]
      );
      if (!changed) return { row, previous, target, ev, sub, silent: true };
      const ctxBefore = makeContext({ locations: await loadLocations(q), companyHolidays: await loadCompanyHolidays(q, previous.start_date, previous.end_date) });
      await audit(q, actor, 'absence.update', {
        subject: target,
        departmentId: target.department_id,
        details: { ...absenceSnapshot(row, ev.counts.counted), before: absenceSnapshot(previous, countDays(previous, target, ctxBefore).counted) }
      });
      return { row, previous, target, ev, sub };
    });
    if (!out.silent) await notify({ action: out.row.status === 'pending' && out.previous.status !== 'pending' ? 'requested' : 'updated', actor, target: out.target, absence: out.row, before: out.previous, counted: out.ev.counts.counted, substituteName: out.sub ? fullName(out.sub) : null });
    res.json({ absence: presentAbsence(out.row, actor.id === out.target.id && Boolean(s.defaults.sickMark)), days: out.ev.counts.counted, quota: out.ev.quota, warnings: out.ev.warnings });
  });

  // Antrag genehmigen oder ablehnen: Teamleitung der Abteilung oder Haupt-Admin
  r.post('/absences/:id/decision', requireAuth, async (req, res) => {
    const actor = req.user;
    const id = check.id(req.params.id, 'id');
    const approve = check.bool(req.body?.approve, 'approve');
    const note = check.optionalString(req.body?.note, 'note', { max: 300 });
    const out = await db.tx(async q => {
      const row = await q.one(`SELECT ${ABSENCE_COLS} FROM absences a WHERE a.id = $1 FOR UPDATE`, [id]);
      if (!row) fail(404, 'not_found');
      const target = await q.one(`SELECT ${USER_COLS} FROM users u WHERE u.id = $1`, [row.user_id]);
      if (!canManageUser(actor, target)) fail(403, 'forbidden');
      if (row.status !== 'pending') fail(409, 'not_pending');
      const updated = await q.one(
        `UPDATE absences AS a SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4 WHERE a.id = $1 RETURNING ${ABSENCE_COLS}`,
        [id, approve ? 'approved' : 'rejected', actor.id, note]
      );
      const ctx = makeContext({ locations: await loadLocations(q), companyHolidays: await loadCompanyHolidays(q, row.start_date, row.end_date) });
      const counted = countDays(row, target, ctx).counted;
      await audit(q, actor, approve ? 'absence.approve' : 'absence.reject', { subject: target, departmentId: target.department_id, details: { ...absenceSnapshot(updated, counted), ...(note ? { note } : {}) } });
      return { row: updated, target, counted };
    });
    await notify({ action: approve ? 'approved' : 'rejected', actor, target: out.target, absence: out.row, counted: out.counted, note, onlyTarget: true });
    res.json({ ok: true, status: out.row.status });
  });

  r.delete('/absences/:id', requireAuth, async (req, res) => {
    const actor = req.user;
    const id = check.id(req.params.id, 'id');
    const out = await db.tx(async q => {
      const row = await q.one(`SELECT ${ABSENCE_COLS} FROM absences a WHERE a.id = $1 FOR UPDATE`, [id]);
      if (!row) fail(404, 'not_found');
      const target = await q.one(`SELECT ${USER_COLS} FROM users u WHERE u.id = $1`, [row.user_id]);
      assertMayEdit(actor, target);
      const ctx = makeContext({ locations: await loadLocations(q), companyHolidays: await loadCompanyHolidays(q, row.start_date, row.end_date) });
      const counted = countDays(row, target, ctx).counted;
      await q.query('DELETE FROM absences WHERE id = $1', [id]);
      await audit(q, actor, 'absence.cancel', { subject: target, departmentId: target.department_id, details: absenceSnapshot(row, counted) });
      return { row, target, counted };
    });
    // Einen abgelehnten Antrag zu entfernen, ist keine Nachricht wert
    if (out.row.status !== 'rejected') await notify({ action: 'cancelled', actor, target: out.target, absence: out.row, counted: out.counted });
    res.json({ ok: true });
  });

  return r;
}
