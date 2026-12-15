// Angaben und Einstellungen des angemeldeten Benutzers, „Mein Urlaub“.
import express from 'express';
import { presentAbsence } from '../absence-service.js';
import { yearOf } from '../dates.js';
import { check, fullName } from '../http.js';
import { STATES } from '../holidays.js';
import { loadAbsences, loadContext, loadDepartments, loadLocations, quotaPolicy, quotasFor } from '../repo.js';
import { TYPES, VIS_LEVELS, companyHolidayDays, countDays, inSight } from '../rules.js';
import { randomToken } from '../security.js';
import { requireAuth } from '../sessions.js';

export function meRoutes(app) {
  const { db, config, settings } = app;
  const r = express.Router();

  const icalUrl = async token => `${await settings.baseUrl()}/ical/${token}.ics`;

  r.get('/me', requireAuth, async (req, res) => {
    const u = req.user;
    const [s, departments, locations, logo, mail] = await Promise.all([
      settings.get(),
      loadDepartments(db),
      loadLocations(db),
      db.one("SELECT extract(epoch FROM updated_at)::bigint AS version FROM assets WHERE key = 'logo'"),
      app.mailer.enabled()
    ]);
    res.json({
      user: {
        id: u.id,
        email: u.email,
        firstName: u.first_name,
        lastName: u.last_name,
        groupName: (await db.one('SELECT g.name FROM departments d JOIN department_groups g ON g.id = d.group_id WHERE d.id = $1', [u.department_id]))?.name || null,
        isAdmin: u.is_admin,
        departmentId: u.department_id,
        locationId: u.location_id,
        led: u.led,
        locale: u.locale,
        theme: u.theme,
        visDept: u.vis_dept,
        visCompany: u.vis_company,
        notifyOwn: u.notify_own,
        notifyDept: u.notify_dept,
        hasPassword: u.has_password,
        hasSso: u.has_sso,
        icalUrl: await icalUrl(u.ical_token)
      },
      today: req.today,
      // nur Abteilungen im eigenen Sichtkreis (Gruppen)
      departments: departments.filter(d => inSight(u, d.id, new Set(u.led), new Map(departments.map(x => [x.id, x.group_id])))).map(d => ({ id: d.id, name: d.name })),
      locations: locations.map(l => ({ id: l.id, name: l.name, state: l.state })),
      states: STATES,
      app: {
        name: s.appearance.appName,
        accent: s.appearance.accent,
        logoVersion: logo ? logo.version : null,
        mail,
        selfEntitlement: Boolean(s.defaults.selfEntitlement),
        sickMark: Boolean(s.defaults.sickMark),
        approval: Boolean(s.rules.approval),
        carryover: s.rules.carryover.enabled ? { maxDays: s.rules.carryover.maxDays, expiry: s.rules.carryover.expiry, firstYear: s.rules.carryover.firstYear } : null
      },
      // Offene Anträge, über die der Benutzer entscheiden kann (für den Hinweis in der Navigation)
      requests: u.is_admin || u.led.length
        ? (await db.one(
            `SELECT count(*)::int AS n FROM absences a JOIN users t ON t.id = a.user_id
             WHERE a.status = 'pending' AND t.active AND ($1 OR t.department_id = ANY($2::bigint[]))`,
            [u.is_admin, u.led]
          )).n
        : 0
    });
  });

  r.patch('/me', requireAuth, async (req, res) => {
    const b = req.body || {};
    const set = [];
    const params = [];
    const add = (column, value) => {
      params.push(value);
      set.push(`${column} = $${params.length}`);
    };
    if ('locale' in b) add('locale', check.oneOf(b.locale, 'locale', ['de', 'en']));
    if ('theme' in b) add('theme', check.oneOf(b.theme, 'theme', ['light', 'dark']));
    if ('visDept' in b) add('vis_dept', check.oneOf(b.visDept, 'visDept', VIS_LEVELS));
    if ('visCompany' in b) add('vis_company', check.oneOf(b.visCompany, 'visCompany', VIS_LEVELS));
    if ('notifyOwn' in b) add('notify_own', check.bool(b.notifyOwn, 'notifyOwn'));
    if ('notifyDept' in b) add('notify_dept', check.bool(b.notifyDept, 'notifyDept'));
    if (set.length) {
      params.push(req.user.id);
      await db.query(`UPDATE users SET ${set.join(', ')} WHERE id = $${params.length}`, params);
    }
    res.json({ ok: true });
  });

  // Neuen Abo-Link erzeugen; der bisherige Link wird damit ungültig.
  r.post('/me/ical-token', requireAuth, async (req, res) => {
    const token = randomToken(24);
    await db.query('UPDATE users SET ical_token = $1 WHERE id = $2', [token, req.user.id]);
    res.json({ icalUrl: await icalUrl(token) });
  });

  r.get('/me/overview', requireAuth, async (req, res) => {
    const me = req.user;
    const year = check.int(req.query.year ?? yearOf(req.today), 'year', { min: 2000, max: 2100 });
    const first = `${year}-01-01`;
    const last = `${year}-12-31`;
    const s = await settings.get();
    const [ctx, all, quotas] = await Promise.all([
      loadContext(db, first, last),
      loadAbsences(db, { from: first, to: last, userIds: [me.id], rejected: true }),
      quotasFor(db, [me], year, req.today, quotaPolicy(s))
    ]);
    // Abgelehnte Anträge zählen nirgends mit; sie erscheinen nur in einer eigenen Liste
    const absences = all.filter(a => a.status !== 'rejected');
    const subIds = [...new Set(absences.map(a => a.substitute_id).filter(Boolean))];
    const subs = subIds.length ? await db.many('SELECT id, first_name, last_name FROM users WHERE id = ANY($1::bigint[])', [subIds]) : [];
    const subName = new Map(subs.map(u => [u.id, fullName(u)]));
    const sick = absences.filter(a => a.type === 'absent');
    const sickMark = Boolean(s.defaults.sickMark);
    let sickDays = 0;

    const stats = Object.fromEntries(TYPES.filter(t => t !== 'vacation').map(t => [t, 0]));
    const items = absences.map(a => {
      const counted = countDays(a, me, ctx);
      if (a.type !== 'vacation') stats[a.type] += counted.byYear[year] || 0;
      if (sickMark && a.marked_sick) sickDays += counted.byYear[year] || 0;
      return { ...presentAbsence(a, sickMark), days: counted.counted, daysInYear: counted.byYear[year] || 0, substitute: a.substitute_id ? subName.get(a.substitute_id) || null : null };
    });

    res.json({
      year,
      today: req.today,
      quota: quotas.get(me.id),
      absences: items,
      rejected: all.filter(a => a.status === 'rejected').map(a => ({ ...presentAbsence(a, sickMark), days: countDays(a, me, ctx).counted })),
      companyHolidays: ctx.companyHolidays
        .filter(c => c.department_id == null || c.department_id === me.department_id)
        .map(c => ({ id: c.id, name: c.name, start: c.start_date, end: c.end_date, days: companyHolidayDays(me, c, first, last, sick, ctx) })),
      holidays: ctx.holidaysOf(me.location_id, year),
      stats,
      // nur für die Person selbst und nur, wenn die Krank-Markierung freigegeben ist
      ...(sickMark ? { sickDays } : {})
    });
  });

  return r;
}
