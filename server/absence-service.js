// Prüfung einer neuen oder geänderten Abwesenheit gegen alle Regeln.
import { eachDay, yearOf } from './dates.js';
import { check, fail } from './http.js';
import { USER_COLS, canManageUser, loadAbsences, loadContext, loadEntitlementRows } from './repo.js';
import { AWAY_TYPES, TYPES, VIS_LEVELS, chainStart, countDays, groupByUser, overlaps, quotaYears, staffing } from './rules.js';

const round1 = x => Math.round(x * 10) / 10;

/**
 * Übernimmt die Felder aus der Anfrage in einen Datensatz (base enthält bei Änderungen den bisherigen Stand)
 * und prüft ihn formal.
 */
export function normalizeAbsence(body, base = {}) {
  const b = { ...base };
  if ('type' in body) b.type = check.oneOf(body.type, 'type', TYPES);
  if ('start' in body) b.start_date = check.date(body.start, 'start');
  if ('end' in body) b.end_date = check.date(body.end, 'end');
  if ('startHalf' in body) b.start_half = check.bool(body.startHalf, 'startHalf');
  if ('endHalf' in body) b.end_half = check.bool(body.endHalf, 'endHalf');
  if ('substituteId' in body) b.substitute_id = check.optionalId(body.substituteId, 'substituteId');
  if ('visDept' in body) b.vis_dept = check.oneOf(body.visDept, 'visDept', VIS_LEVELS);
  if ('visCompany' in body) b.vis_company = check.oneOf(body.visCompany, 'visCompany', VIS_LEVELS);
  if (!TYPES.includes(b.type)) fail(400, 'invalid_input', { field: 'type' });
  b.start_half = Boolean(b.start_half);
  b.end_half = Boolean(b.end_half);
  b.substitute_id = b.substitute_id ?? null;
  check.range(b.start_date, b.end_date, { maxDays: 366 });
  if (b.start_date === b.end_date && b.start_half && b.end_half) fail(400, 'invalid_input', { field: 'endHalf' });
  // Öffentlich ('type') oder privat ('busy'), getrennt für die eigene Abteilung und die übrige Firma
  b.vis_dept = b.vis_dept === 'type' ? 'type' : 'busy';
  b.vis_company = b.vis_company === 'type' ? 'type' : 'busy';
  // Die neutrale Art nennt keinen Grund; die Sichtbarkeit spielt für sie keine Rolle
  if (b.type === 'absent') b.vis_dept = b.vis_company = 'busy';
  return b;
}

/** Eine Vertretung muss ein aktiver Kollege aus derselben Abteilung sein. */
export async function checkSubstitute(q, target, substituteId) {
  if (substituteId == null) return null;
  if (substituteId === target.id) fail(400, 'invalid_substitute');
  const sub = await q.one('SELECT id, first_name, last_name, department_id FROM users WHERE id = $1 AND active', [substituteId]);
  if (!sub || target.department_id == null || sub.department_id !== target.department_id) fail(400, 'invalid_substitute');
  return sub;
}

/**
 * Prüft einen Eintrag fachlich.
 *   actor     wer einträgt
 *   target    für wen (Benutzerzeile mit department_id, location_id, counted_from)
 *   entry     der neue Stand
 *   previous  der bisherige Stand bei einer Änderung (sonst null)
 * Liefert Zählung, Kontostand, Warnungen und – wenn der Eintrag so nicht zulässig ist – error.
 * Teamleitung der Abteilung und Haupt-Admin dürfen die Urlaubssperre übersteuern; das Kontingent darf niemand überziehen.
 */
export async function evaluateAbsence(q, { actor, target, entry, previous = null, today, policy }) {
  const override = canManageUser(actor, target);
  const years = [...new Set([yearOf(entry.start_date), yearOf(entry.end_date)])];
  const carry = Boolean(policy.carryover?.enabled);
  // Mit Übertrag hängen die Konten der Jahre zusammen: Vorjahre speisen den Übertrag, Folgejahre zehren von ihm
  const first = `${Math.min(years[0], chainStart(target, years[years.length - 1], policy.carryover))}-01-01`;
  const others = (await loadAbsences(q, { from: first, to: carry ? '2100-12-31' : `${years[years.length - 1]}-12-31`, userIds: [target.id] })).filter(a => !previous || a.id !== previous.id);
  let lastYear = years[years.length - 1];
  if (carry) for (const a of others) if (a.type === 'vacation') lastYear = Math.max(lastYear, yearOf(a.end_date));
  const ctx = await loadContext(q, first, `${lastYear}-12-31`);
  const result = { counts: countDays(entry, target, ctx), quota: [], warnings: [], error: null };

  // Überschneidung mit eigenen Einträgen (halbe Tage dürfen sich einen Tag teilen)
  const clash = others.find(a => overlaps(a, entry));
  if (clash) result.error = { code: 'overlap', details: { type: clash.type, start: clash.start_date, end: clash.end_date } };

  if (entry.type === 'vacation') {
    // Urlaubssperre
    const seen = new Set();
    for (const date of eachDay(entry.start_date, entry.end_date)) {
      const block = ctx.block(target, date);
      if (!block || seen.has(block.id)) continue;
      seen.add(block.id);
      result.warnings.push({ code: 'block', name: block.name, start: block.start_date, end: block.end_date, blocking: !override });
      if (!override && !result.error) result.error = { code: 'blocked', details: { name: block.name, start: block.start_date, end: block.end_date } };
    }

    // Urlaubskonto der betroffenen Jahre (mit Übertrag auch der Folgejahre, in denen schon Urlaub steht)
    const withEntry = [...others, entry];
    // Ein abgelehnter Antrag zählte bisher nicht mit
    const withPrevious = previous && previous.status !== 'rejected' ? [...others, previous] : others;
    const entitlementRows = (await loadEntitlementRows(q, [target.id], lastYear)).get(target.id);
    const accounts = list => quotaYears(target, years[0], lastYear, { absences: list, entitlementRows, today, ...policy }, ctx);
    const before = accounts(others);
    const current = accounts(withPrevious);
    const after = accounts(withEntry);
    for (let year = years[0]; year <= lastYear; year++) {
      const touched = result.counts.byYear[year] > 0;
      if (!touched && years.includes(year)) continue;
      if (touched) result.quota.push({ year, before: before.get(year).free, after: after.get(year).free });
      // Nur beanstanden, wenn der Eintrag das Konto ins Minus bringt oder ein Minus vergrößert
      const own = after.get(year).ownFree;
      if (own < 0 && own < current.get(year).ownFree) {
        const missing = round1(-own);
        result.warnings.push({ code: 'quota', year, missing, blocking: true });
        if (!result.error) result.error = { code: 'quota_exceeded', details: { year, missing } };
      }
    }
  }

  // Mindestbesetzung (nur Warnung)
  if (AWAY_TYPES.has(entry.type) && target.department_id != null) {
    const dept = await q.one('SELECT id, name, min_staff FROM departments WHERE id = $1', [target.department_id]);
    if (dept && dept.min_staff > 0) {
      const members = await q.many(`SELECT ${USER_COLS} FROM users u WHERE u.active AND u.department_id = $1`, [dept.id]);
      const all = await loadAbsences(q, { from: entry.start_date, to: entry.end_date, userIds: members.map(m => m.id) });
      const byUser = groupByUser(all.filter(a => !previous || a.id !== previous.id));
      const withEntryMap = new Map(byUser);
      withEntryMap.set(target.id, [...(byUser.get(target.id) || []), entry]);
      const dates = [];
      let lowest = Infinity;
      for (const date of eachDay(entry.start_date, entry.end_date)) {
        const after = staffing(members, withEntryMap, date, ctx);
        if (!after || after.present >= dept.min_staff) continue;
        const before = staffing(members, byUser, date, ctx);
        // Nur Tage melden, an denen dieser Eintrag die Besetzung verschlechtert
        if (before && before.present <= after.present) continue;
        dates.push(date);
        lowest = Math.min(lowest, after.present);
      }
      if (dates.length) result.warnings.push({ code: 'staffing', department: dept.name, min: dept.min_staff, present: lowest, dates });
    }
  }

  return result;
}

/**
 * Form einer Abwesenheit in der Schnittstelle.
 * own: Der Empfänger ist die Person selbst und private Angaben sind freigegeben – nur dann werden Krank-Markierung und Notiz mitgeliefert.
 */
export function presentAbsence(a, own = false) {
  return {
    ...(own ? { sick: Boolean(a.marked_sick), note: a.own_note || '' } : {}),
    id: a.id,
    userId: a.user_id,
    type: a.type,
    start: a.start_date,
    end: a.end_date,
    startHalf: a.start_half,
    endHalf: a.end_half,
    substituteId: a.substitute_id,
    visDept: a.vis_dept,
    visCompany: a.vis_company,
    status: a.status,
    ...(a.status === 'rejected' ? { decisionNote: a.decision_note || '' } : {})
  };
}

const PERIOD_FIELDS = ['type', 'start_date', 'end_date', 'start_half', 'end_half'];

/**
 * Status eines neuen oder geänderten Eintrags. Mit eingeschalteter Genehmigung gilt Urlaub, den jemand für sich
 * selbst einträgt, erst nach der Entscheidung von Teamleitung oder Haupt-Admin. Wer die Person verwaltet, trägt
 * direkt gültig ein. Ändert sich an einem genehmigten Urlaub weder Art noch Zeitraum, bleibt er genehmigt.
 */
export function statusFor(approval, actor, target, entry, previous = null) {
  if (!approval || entry.type !== 'vacation') return 'approved';
  const samePeriod = Boolean(previous) && PERIOD_FIELDS.every(k => String(entry[k]) === String(previous[k]));
  if (canManageUser(actor, target)) return samePeriod && previous.status === 'pending' ? 'pending' : 'approved';
  return samePeriod && previous.status === 'approved' ? 'approved' : 'pending';
}

/** Kurzfassung eines Eintrags für das Änderungsprotokoll. */
export function absenceSnapshot(a, counted) {
  // bewusst ohne die privaten Angaben (Krank-Markierung, Notiz)
  return { type: a.type, start: a.start_date, end: a.end_date, startHalf: a.start_half, endHalf: a.end_half, days: counted, ...(a.status === 'pending' ? { pending: true } : {}) };
}
