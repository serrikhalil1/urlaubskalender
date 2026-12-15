// Datenbankabfragen, die mehrere Schnittstellen gemeinsam nutzen.
import { fullName } from './http.js';
import { chainStart, groupByUser, makeContext, quotaYears, resolveEntitlement } from './rules.js';

const userCols = timezone => `u.id, u.email, u.first_name, u.last_name, u.is_admin, u.active, u.department_id, u.location_id,
  u.locale, u.theme, u.vis_dept, u.vis_company, u.notify_own, u.notify_dept, (u.created_at AT TIME ZONE '${timezone}')::date AS counted_from`;

/** Spalten eines Benutzers, wie sie die Fachregeln brauchen. counted_from = Tag der Kontoanlage (in der Zeitzone der Anwendung). */
export let USER_COLS = userCols('Europe/Berlin');

/** Stellt die Zeitzone für Datumsumrechnungen ein (einmal beim Start). */
export function configureTimezone(timezone) {
  if (!/^[A-Za-z0-9_+\-/]+$/.test(timezone)) throw new Error('APP_TIMEZONE ist keine gültige Zeitzone.');
  USER_COLS = userCols(timezone);
}

const LED = `(SELECT COALESCE(json_agg(dl.department_id), '[]'::json) FROM department_leads dl WHERE dl.user_id = u.id) AS led`;

export const ABSENCE_COLS = `a.id, a.user_id, a.type, a.start_date, a.end_date, a.start_half, a.end_half,
  a.substitute_id, a.vis_dept, a.vis_company, a.marked_sick, a.own_note, a.created_by, a.created_at, a.updated_at,
  a.status, a.decision_note`;

/** Benutzer samt Liste der Abteilungen, die er leitet (led). */
export function loadUser(q, id) {
  return q.one(
    `SELECT ${USER_COLS}, ${LED}, u.password_hash IS NOT NULL AS has_password, u.oidc_sub IS NOT NULL AS has_sso, u.ical_token
     FROM users u WHERE u.id = $1`,
    [id]
  );
}

export function loadSessionUser(q, sessionId, maxDays = 3650) {
  return q.one(
    `SELECT s.last_seen_at, ${USER_COLS}, ${LED}, u.password_hash IS NOT NULL AS has_password, u.oidc_sub IS NOT NULL AS has_sso, u.ical_token
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.id = $1 AND s.expires_at > now() AND s.created_at > now() - $2 * interval '1 day' AND u.active`,
    [sessionId, maxDays]
  );
}

export const loadActiveUsers = q => q.many(`SELECT ${USER_COLS} FROM users u WHERE u.active ORDER BY lower(u.last_name), lower(u.first_name), u.id`);
export const loadLocations = q => q.many('SELECT id, name, state, options FROM locations ORDER BY lower(name)');
export const loadDepartments = q => q.many('SELECT id, name, min_staff, group_id FROM departments ORDER BY lower(name)');

export const loadCompanyHolidays = (q, from, to) =>
  q.many('SELECT id, name, start_date, end_date, department_id FROM company_holidays WHERE end_date >= $1 AND start_date <= $2 ORDER BY start_date, id', [from, to]);

export const loadBlocks = (q, from, to) =>
  q.many('SELECT id, name, start_date, end_date, department_id FROM blocks WHERE end_date >= $1 AND start_date <= $2 ORDER BY start_date, id', [from, to]);

/**
 * Abwesenheiten, die den Zeitraum berühren; optional auf Benutzer und Arten eingeschränkt.
 * Abgelehnte Anträge zählen nirgends mit und werden nur mit rejected: true mitgeliefert.
 */
export function loadAbsences(q, { from, to, userIds = null, types = null, rejected = false }) {
  const params = [from, to];
  let sql = `SELECT ${ABSENCE_COLS} FROM absences a WHERE a.end_date >= $1 AND a.start_date <= $2`;
  if (!rejected) sql += ` AND a.status <> 'rejected'`;
  if (userIds) {
    params.push(userIds);
    sql += ` AND a.user_id = ANY($${params.length}::bigint[])`;
  }
  if (types) {
    params.push(types);
    sql += ` AND a.type = ANY($${params.length}::text[])`;
  }
  return q.many(sql + ' ORDER BY a.start_date, a.id', params);
}

/** Rechenkontext (Standorte, Betriebsferien, Sperren) für einen Zeitraum. */
export async function loadContext(q, from, to) {
  const [locations, companyHolidays, blocks] = await Promise.all([loadLocations(q), loadCompanyHolidays(q, from, to), loadBlocks(q, from, to)]);
  return makeContext({ locations, companyHolidays, blocks });
}

/** Jahresansprüche mehrerer Benutzer: Map userId -> { days, correction, note, explicit }. */
export async function loadEntitlements(q, userIds, year, defaultDays) {
  const rows = userIds.length
    ? await q.many(
        `SELECT DISTINCT ON (user_id) user_id, year, days, correction, note
         FROM entitlements WHERE user_id = ANY($1::bigint[]) AND year <= $2
         ORDER BY user_id, year DESC`,
        [userIds, year]
      )
    : [];
  const byUser = new Map(rows.map(r => [r.user_id, r]));
  const out = new Map();
  for (const id of userIds) {
    const row = byUser.get(id);
    out.set(id, resolveEntitlement(row ? [row] : [], year, defaultDays));
  }
  return out;
}

/** Alle Jahresansprüche mehrerer Benutzer bis zu einem Jahr: Map userId -> Zeilen. */
export async function loadEntitlementRows(q, userIds, year) {
  const rows = userIds.length ? await q.many('SELECT user_id, year, days, correction, note FROM entitlements WHERE user_id = ANY($1::bigint[]) AND year <= $2', [userIds, year]) : [];
  const out = new Map(userIds.map(id => [id, []]));
  for (const r of rows) out.get(r.user_id).push(r);
  return out;
}

/** Was die Kontoberechnung aus den Einstellungen braucht: Standardanspruch und Übertragsregel. */
export const quotaPolicy = s => ({ defaultDays: s.defaults.annualDays, carryover: s.rules.carryover });

/**
 * Urlaubskonten mehrerer Benutzer für ein Jahr: Map userId -> Konto.
 * users: Zeilen mit id, department_id, location_id, counted_from. policy: siehe quotaPolicy.
 */
export async function quotasFor(q, users, year, today, policy) {
  const out = new Map();
  if (!users.length) return out;
  // Mit Übertrag hängt das Konto von den Vorjahren ab
  const start = Math.min(...users.map(u => chainStart(u, year, policy.carryover)));
  const first = `${start}-01-01`;
  const last = `${year}-12-31`;
  const ids = users.map(u => u.id);
  const [ctx, absences, entitlements] = await Promise.all([
    loadContext(q, first, last),
    loadAbsences(q, { from: first, to: last, userIds: ids, types: ['vacation', 'absent'] }),
    loadEntitlementRows(q, ids, year)
  ]);
  const byUser = groupByUser(absences);
  for (const u of users) {
    out.set(u.id, quotaYears(u, year, year, { absences: byUser.get(u.id) || [], entitlementRows: entitlements.get(u.id), today, ...policy }, ctx).get(year));
  }
  return out;
}

export const canManageDept = (actor, departmentId) => actor.is_admin || (departmentId != null && actor.led.includes(departmentId));
export const canManageUser = (actor, target) => actor.is_admin || (target.department_id != null && actor.led.includes(target.department_id));

/** Schreibt einen Eintrag ins Änderungsprotokoll. */
export async function audit(q, actor, action, { subject = null, departmentId = null, details = {} } = {}) {
  await q.query(
    `INSERT INTO audit_log (actor_id, actor_name, action, subject_id, subject_name, department_id, details)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [actor?.id ?? null, actor ? fullName(actor) : 'System', action, subject?.id ?? null, subject ? fullName(subject) : null, departmentId, JSON.stringify(details)]
  );
}
