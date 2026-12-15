// Funktionen der Teamleitung: Übersicht, Kontingente, Mindestbesetzung, Urlaubssperren, Betriebsferien, Protokoll, CSV-Export.
import express from 'express';
import { eachDay, maxISO, yearOf } from '../dates.js';
import { check, fail, fullName } from '../http.js';
import { formatNumber, tr } from '../i18n.js';
import { ABSENCE_COLS, USER_COLS, audit, canManageDept, canManageUser, loadAbsences, loadContext, loadLocations, quotaPolicy, quotasFor } from '../repo.js';
import { awayPart, countDays, groupByUser, staffing } from '../rules.js';
import { requireAuth } from '../sessions.js';

export function departmentRoutes(app) {
  const { db, settings } = app;
  const r = express.Router();

  async function loadManagedDept(req) {
    const id = check.id(req.params.id, 'id');
    const dept = await db.one('SELECT id, name, min_staff FROM departments WHERE id = $1', [id]);
    if (!dept) fail(404, 'not_found');
    if (!canManageDept(req.user, dept.id)) fail(403, 'forbidden');
    return dept;
  }

  const membersOf = deptId => db.many(`SELECT ${USER_COLS} FROM users u WHERE u.active AND u.department_id = $1 ORDER BY lower(u.last_name), lower(u.first_name), u.id`, [deptId]);

  // Abteilungen, die der Benutzer verwaltet (Haupt-Admin: alle)
  r.get('/departments/managed', requireAuth, async (req, res) => {
    const rows = await db.many(
      `SELECT d.id, d.name, d.min_staff, (SELECT count(*)::int FROM users u WHERE u.department_id = d.id AND u.active) AS members
       FROM departments d ORDER BY lower(d.name)`
    );
    res.json({ departments: rows.filter(d => canManageDept(req.user, d.id)).map(d => ({ id: d.id, name: d.name, minStaff: d.min_staff, members: d.members })) });
  });

  async function overviewData(req, dept, year) {
    const s = await settings.get();
    const first = `${year}-01-01`;
    const last = `${year}-12-31`;
    const today = req.today;
    const [members, locations, leads] = await Promise.all([
      membersOf(dept.id),
      loadLocations(db),
      db.many('SELECT u.first_name, u.last_name FROM department_leads dl JOIN users u ON u.id = dl.user_id WHERE dl.department_id = $1 AND u.active ORDER BY lower(u.last_name)', [dept.id])
    ]);
    const locName = new Map(locations.map(l => [l.id, l.name]));
    const quotas = await quotasFor(db, members, year, today, quotaPolicy(s));
    const rows = members.map(m => ({ id: m.id, firstName: m.first_name, lastName: m.last_name, location: m.location_id ? locName.get(m.location_id) || null : null, ...quotas.get(m.id) }));

    // Besetzung: heute und – ab heute bis Jahresende – Tage unter der Mindestbesetzung
    const ctx = await loadContext(db, first, last);
    const byUser = groupByUser(await loadAbsences(db, { from: first, to: last, userIds: members.map(m => m.id) }));
    const understaffed = [];
    if (dept.min_staff > 0 && members.length && today <= last) {
      for (const date of eachDay(maxISO(today, first), last)) {
        const st = staffing(members, byUser, date, ctx);
        if (st && st.present < dept.min_staff) understaffed.push({ date, present: st.present });
      }
    }
    let todayInfo = null;
    if (yearOf(today) === year) {
      const st = staffing(members, byUser, today, ctx);
      todayInfo = {
        present: st ? st.present : null,
        total: members.length,
        away: members.filter(m => awayPart(byUser.get(m.id) || [], today) > 0).map(fullName)
      };
    }
    return { members, rows, leads: leads.map(fullName), understaffed, todayInfo, carryover: Boolean(s.rules.carryover.enabled) };
  }

  /** Offene Urlaubsanträge der Mitglieder, unabhängig vom angezeigten Jahr. */
  async function pendingRequests(members) {
    if (!members.length) return [];
    const rows = await db.many(`SELECT ${ABSENCE_COLS} FROM absences a WHERE a.status = 'pending' AND a.user_id = ANY($1::bigint[]) ORDER BY a.start_date, a.id`, [members.map(m => m.id)]);
    if (!rows.length) return [];
    const from = rows.reduce((min, a) => (a.start_date < min ? a.start_date : min), rows[0].start_date);
    const to = rows.reduce((max, a) => (a.end_date > max ? a.end_date : max), rows[0].end_date);
    const ctx = await loadContext(db, from, to);
    const byId = new Map(members.map(m => [m.id, m]));
    return rows.map(a => {
      const m = byId.get(a.user_id);
      const sub = a.substitute_id ? byId.get(a.substitute_id) : null;
      return { id: a.id, userId: a.user_id, firstName: m.first_name, lastName: m.last_name, type: a.type, start: a.start_date, end: a.end_date, startHalf: a.start_half, endHalf: a.end_half, days: countDays(a, m, ctx).counted, substitute: sub ? fullName(sub) : null, requestedAt: a.updated_at };
    });
  }

  r.get('/departments/:id/overview', requireAuth, async (req, res) => {
    const dept = await loadManagedDept(req);
    const year = check.int(req.query.year ?? yearOf(req.today), 'year', { min: 2000, max: 2100 });
    const data = await overviewData(req, dept, year);
    const [blocks, companyHolidays] = await Promise.all([
      db.many('SELECT id, name, start_date, end_date, department_id FROM blocks WHERE (department_id = $1 OR department_id IS NULL) AND end_date >= $2 ORDER BY start_date, id', [dept.id, `${year}-01-01`]),
      db.many('SELECT id, name, start_date, end_date, department_id FROM company_holidays WHERE (department_id = $1 OR department_id IS NULL) AND end_date >= $2 ORDER BY start_date, id', [dept.id, `${year}-01-01`])
    ]);
    const shape = x => ({ id: x.id, name: x.name, start: x.start_date, end: x.end_date, departmentId: x.department_id, editable: canManageScope(req.user, x.department_id) });
    res.json({
      year,
      today: req.today,
      department: { id: dept.id, name: dept.name, minStaff: dept.min_staff },
      leads: data.leads,
      members: data.rows,
      totals: { planned: sum(data.rows, 'planned'), free: sum(data.rows, 'free') },
      todayInfo: data.todayInfo,
      understaffed: data.understaffed,
      requests: await pendingRequests(data.members),
      blocks: blocks.map(shape),
      companyHolidays: companyHolidays.map(shape)
    });
  });

  const sum = (rows, key) => Math.round(rows.reduce((total, row) => total + row[key], 0) * 10) / 10;

  // ---- CSV-Export der Kontingentübersicht ----
  r.get('/departments/:id/export.csv', requireAuth, async (req, res) => {
    const dept = await loadManagedDept(req);
    const year = check.int(req.query.year ?? yearOf(req.today), 'year', { min: 2000, max: 2100 });
    const { rows, carryover } = await overviewData(req, dept, year);
    const lc = req.user.locale;
    // Deutsches Excel erwartet Semikolon und Dezimalkomma
    const sep = lc === 'de' ? ';' : ',';
    // Anführungszeichen nur, wenn die Zelle das Trennzeichen, Anführungszeichen oder Zeilenumbrüche enthält
    const quote = s => (s.includes(sep) || /["\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
    // Textzellen, die Excel als Formel deuten könnte, entschärfen
    const cell = v => {
      const s = String(v ?? '');
      return quote(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s);
    };
    const num = v => quote(formatNumber(lc, v).replace(/[^\d.,-]/g, ''));
    // Die Spalte „Übertrag“ gibt es nur, wenn der Haupt-Admin den Übertrag eingeschaltet hat
    const head = ['csv.department', 'csv.year', 'csv.name', 'csv.location', 'csv.entitlement', 'csv.correction', ...(carryover ? ['csv.carry'] : []), 'csv.taken', 'csv.planned', 'csv.free'].map(k => tr(lc, k));
    const lines = [head.map(cell).join(sep)];
    for (const m of rows) {
      lines.push([cell(dept.name), year, cell(`${m.lastName}, ${m.firstName}`), cell(m.location || ''), num(m.entitlement), num(m.correction), ...(carryover ? [num(m.carry - m.carryExpired)] : []), num(m.taken), num(m.planned), num(m.free)].join(sep));
    }
    const filename = `urlaub-${dept.name.replace(/[^\p{L}\p{N}]+/gu, '-').toLowerCase()}-${year}.csv`;
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`, 'Cache-Control': 'no-store' });
    res.send('﻿' + lines.join('\r\n') + '\r\n');
  });

  // ---- Jahresanspruch und Korrektur eines Mitarbeiters ----
  r.put('/users/:id/entitlement', requireAuth, async (req, res) => {
    const id = check.id(req.params.id, 'id');
    const b = req.body || {};
    const year = check.int(b.year, 'year', { min: 2000, max: 2100 });
    const days = check.days(b.days, 'days', { min: 0, max: 366 });
    const correction = check.days(b.correction ?? 0, 'correction', { min: -366, max: 366 });
    const note = check.optionalString(b.note, 'note', { max: 300 });
    const target = await db.one(`SELECT ${USER_COLS} FROM users u WHERE u.id = $1`, [id]);
    if (!target) fail(404, 'user_not_found');
    if (!canManageUser(req.user, target)) fail(403, 'forbidden');
    const s = await settings.get();
    await db.tx(async q => {
      const before = (await quotasFor(q, [target], year, req.today, quotaPolicy(s))).get(target.id);
      await q.query(
        `INSERT INTO entitlements (user_id, year, days, correction, note) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (user_id, year) DO UPDATE SET days = EXCLUDED.days, correction = EXCLUDED.correction, note = EXCLUDED.note`,
        [id, year, days, correction, note]
      );
      await audit(q, req.user, 'entitlement.update', {
        subject: target,
        departmentId: target.department_id,
        details: { year, days, correction, note, before: { days: before.entitlement, correction: before.correction } }
      });
    });
    const after = (await quotasFor(db, [target], year, req.today, quotaPolicy(s))).get(target.id);
    res.json({ quota: after });
  });

  // ---- Eigener Jahresanspruch (z. B. bei Teilzeit): Jeder pflegt ihn selbst; die Korrektur bleibt der Teamleitung vorbehalten ----
  r.put('/me/entitlement', requireAuth, async (req, res) => {
    const b = req.body || {};
    const year = check.int(b.year, 'year', { min: yearOf(req.today), max: 2100 });
    const days = check.days(b.days, 'days', { min: 0, max: 366 });
    const s = await settings.get();
    // Nur wenn der Haupt-Admin es in den Einstellungen freigegeben hat
    if (!s.defaults.selfEntitlement) fail(403, 'forbidden');
    const out = await db.tx(async q => {
      const target = await q.one(`SELECT ${USER_COLS} FROM users u WHERE u.id = $1 FOR UPDATE OF u`, [req.user.id]);
      const before = (await quotasFor(q, [target], year, req.today, quotaPolicy(s))).get(target.id);
      const existing = await q.one('SELECT correction, note FROM entitlements WHERE user_id = $1 AND year = $2', [target.id, year]);
      await q.query(
        `INSERT INTO entitlements (user_id, year, days, correction, note) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (user_id, year) DO UPDATE SET days = EXCLUDED.days`,
        [target.id, year, days, existing?.correction ?? 0, existing?.note ?? '']
      );
      const after = (await quotasFor(q, [target], year, req.today, quotaPolicy(s))).get(target.id);
      // Der neue Anspruch muss den bereits genommenen und geplanten Urlaub decken
      if (after.ownFree < 0 && after.ownFree < before.ownFree) fail(422, 'quota_exceeded', { year, missing: Math.round(-after.ownFree * 10) / 10 });
      await audit(q, req.user, 'entitlement.update', {
        subject: target,
        departmentId: target.department_id,
        details: { year, days, correction: existing?.correction ?? 0, note: existing?.note ?? '', self: true, before: { days: before.entitlement, correction: before.correction } }
      });
      return after;
    });
    res.json({ quota: out });
  });

  // ---- Mindestbesetzung ----
  r.put('/departments/:id/min-staff', requireAuth, async (req, res) => {
    const dept = await loadManagedDept(req);
    const minStaff = check.int(req.body?.minStaff, 'minStaff', { min: 0, max: 10000 });
    await db.tx(async q => {
      await q.query('UPDATE departments SET min_staff = $1 WHERE id = $2', [minStaff, dept.id]);
      await audit(q, req.user, 'department.minstaff', { departmentId: dept.id, details: { department: dept.name, minStaff, before: dept.min_staff } });
    });
    res.json({ ok: true });
  });

  // ---- Urlaubssperren und Betriebsferien (firmenweit nur durch den Haupt-Admin) ----
  const canManageScope = (user, departmentId) => (departmentId == null ? user.is_admin : canManageDept(user, departmentId));

  function periodRoutes(path, table, action) {
    async function parse(req, base = {}) {
      const b = req.body || {};
      const out = { ...base };
      if ('name' in b) out.name = check.string(b.name, 'name', { max: 120 });
      if ('start' in b) out.start_date = check.date(b.start, 'start');
      if ('end' in b) out.end_date = check.date(b.end, 'end');
      if ('departmentId' in b) out.department_id = check.optionalId(b.departmentId, 'departmentId');
      if (!out.name) fail(400, 'invalid_input', { field: 'name' });
      check.range(out.start_date, out.end_date, { maxDays: 366 });
      out.department_id = out.department_id ?? null;
      if (out.department_id != null && !(await db.one('SELECT 1 AS ok FROM departments WHERE id = $1', [out.department_id]))) fail(400, 'invalid_input', { field: 'departmentId' });
      if (!canManageScope(req.user, out.department_id)) fail(403, 'forbidden');
      return out;
    }
    const details = x => ({ name: x.name, start: x.start_date, end: x.end_date, companyWide: x.department_id == null });
    const shape = x => ({ id: x.id, name: x.name, start: x.start_date, end: x.end_date, departmentId: x.department_id });

    r.post(path, requireAuth, async (req, res) => {
      const p = await parse(req);
      const row = await db.tx(async q => {
        const created = await q.one(`INSERT INTO ${table} (name, start_date, end_date, department_id, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id, name, start_date, end_date, department_id`, [p.name, p.start_date, p.end_date, p.department_id, req.user.id]);
        await audit(q, req.user, `${action}.create`, { departmentId: created.department_id, details: details(created) });
        return created;
      });
      res.status(201).json(shape(row));
    });

    r.patch(`${path}/:id`, requireAuth, async (req, res) => {
      const existing = await db.one(`SELECT id, name, start_date, end_date, department_id FROM ${table} WHERE id = $1`, [check.id(req.params.id, 'id')]);
      if (!existing) fail(404, 'not_found');
      if (!canManageScope(req.user, existing.department_id)) fail(403, 'forbidden');
      const p = await parse(req, existing);
      const row = await db.tx(async q => {
        const updated = await q.one(`UPDATE ${table} SET name = $2, start_date = $3, end_date = $4, department_id = $5 WHERE id = $1 RETURNING id, name, start_date, end_date, department_id`, [existing.id, p.name, p.start_date, p.end_date, p.department_id]);
        await audit(q, req.user, `${action}.update`, { departmentId: updated.department_id, details: { ...details(updated), before: details(existing) } });
        return updated;
      });
      res.json(shape(row));
    });

    r.delete(`${path}/:id`, requireAuth, async (req, res) => {
      const existing = await db.one(`SELECT id, name, start_date, end_date, department_id FROM ${table} WHERE id = $1`, [check.id(req.params.id, 'id')]);
      if (!existing) fail(404, 'not_found');
      if (!canManageScope(req.user, existing.department_id)) fail(403, 'forbidden');
      await db.tx(async q => {
        await q.query(`DELETE FROM ${table} WHERE id = $1`, [existing.id]);
        await audit(q, req.user, `${action}.delete`, { departmentId: existing.department_id, details: details(existing) });
      });
      res.json({ ok: true });
    });
  }
  periodRoutes('/blocks', 'blocks', 'block');
  periodRoutes('/company-holidays', 'company_holidays', 'companyholiday');

  // ---- Änderungsprotokoll der Abteilung ----
  r.get('/departments/:id/log', requireAuth, async (req, res) => {
    const dept = await loadManagedDept(req);
    const limit = check.int(req.query.limit ?? 50, 'limit', { min: 1, max: 200 });
    const before = req.query.before != null ? check.id(req.query.before, 'before') : null;
    const rows = await db.many(
      `SELECT id, at, actor_name, action, subject_name, details FROM audit_log
       WHERE department_id = $1 AND ($2::bigint IS NULL OR id < $2) ORDER BY id DESC LIMIT $3`,
      [dept.id, before, limit]
    );
    res.json({ entries: rows.map(logShape) });
  });

  return r;
}

export const logShape = e => ({ id: e.id, at: e.at, actor: e.actor_name, action: e.action, subject: e.subject_name, details: e.details });
