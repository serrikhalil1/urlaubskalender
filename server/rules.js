// Fachregeln ohne Datenbankzugriff: Tageszählung, Urlaubskonto, Überschneidung, Mindestbesetzung, Sichtbarkeit.
import { dayIndex, eachDay, isWeekend, maxISO, minISO, yearOf } from './dates.js';
import { holidaysFor } from './holidays.js';

// 'absent' ist die neutrale Art ohne Grund (ungeplant abwesend, z. B. krank): zählt nicht aufs Kontingent.
export const TYPES = ['vacation', 'absent', 'homeoffice', 'business_trip', 'special_leave', 'overtime'];
/** Arten, die bei der Mindestbesetzung als abwesend zählen. Homeoffice und Dienstreise gelten als anwesend. */
export const AWAY_TYPES = new Set(['vacation', 'absent', 'special_leave', 'overtime']);
/** Sichtbarkeit je Abteilung und übrige Firma: 'type' = öffentlich (Art sichtbar), 'busy' = privat (nur „abwesend“). */
export const VIS_LEVELS = ['type', 'busy'];

const round1 = x => Math.round(x * 10) / 10;

/**
 * Rechenkontext mit Standorten (für Feiertage), Betriebsferien und Urlaubssperren.
 * Benutzerobjekte brauchen: id, department_id, location_id und optional counted_from (Datum der Kontoanlage).
 */
export function makeContext({ locations = [], companyHolidays = [], blocks = [] } = {}) {
  const locById = new Map(locations.map(l => [l.id, l]));
  const holidaysOf = (locationId, year) => {
    const loc = locationId != null ? locById.get(locationId) : null;
    return loc ? holidaysFor(year, loc.state, loc.options) : holidaysFor(year, null);
  };
  const ctx = {
    companyHolidays,
    blocks,
    holidaysOf,
    /** Feiertags-Schlüssel am Standort des Benutzers oder null. */
    holiday: (user, date) => holidaysOf(user.location_id, yearOf(date))[date] || null,
    /** Betriebsferien, in deren Zeitraum und Geltungsbereich das Datum für den Benutzer liegt. */
    companyHolidayAt(user, date) {
      for (const c of companyHolidays) {
        if (date >= c.start_date && date <= c.end_date && (c.department_id == null || c.department_id === user.department_id)) return c;
      }
      return null;
    },
    /** Wie companyHolidayAt, aber nur ab dem Tag, an dem das Benutzerkonto angelegt wurde (ab dann wird angerechnet). */
    companyHolidayCounted(user, date) {
      if (user.counted_from && date < user.counted_from) return null;
      return ctx.companyHolidayAt(user, date);
    },
    /** Urlaubssperre, die an dem Datum für den Benutzer gilt. */
    block(user, date) {
      for (const b of blocks) {
        if (date >= b.start_date && date <= b.end_date && (b.department_id == null || b.department_id === user.department_id)) return b;
      }
      return null;
    }
  };
  return ctx;
}

/** Welche Tageshälften eine Abwesenheit an einem Datum abdeckt. */
export function coverage(a, date) {
  if (date < a.start_date || date > a.end_date) return { am: false, pm: false };
  return { am: !(a.start_half && date === a.start_date), pm: !(a.end_half && date === a.end_date) };
}

/** Anteil des Tages (0, 0,5 oder 1), den eine Abwesenheit abdeckt. */
export function partOf(a, date) {
  const c = coverage(a, date);
  return (c.am ? 0.5 : 0) + (c.pm ? 0.5 : 0);
}

/** Zeitraum in halben Tagen (für die Überschneidungsprüfung). */
export function slotRange(a) {
  return [dayIndex(a.start_date) * 2 + (a.start_half ? 1 : 0), dayIndex(a.end_date) * 2 + (a.end_half ? 0 : 1)];
}

export function overlaps(a, b) {
  const [s1, e1] = slotRange(a);
  const [s2, e2] = slotRange(b);
  return s1 <= e2 && s2 <= e1;
}

/**
 * Zählt die Tage einer Abwesenheit: Wochenenden und Feiertage zählen nie,
 * bei Urlaub werden bereits angerechnete Betriebsferien übersprungen.
 */
export function countDays(a, user, ctx) {
  const res = { calendar: 0, weekend: 0, holidays: [], companyHoliday: 0, half: 0, counted: 0, byYear: {} };
  for (const date of eachDay(a.start_date, a.end_date)) {
    res.calendar++;
    if (isWeekend(date)) {
      res.weekend++;
      continue;
    }
    const key = ctx.holiday(user, date);
    if (key) {
      res.holidays.push({ date, key });
      continue;
    }
    if (a.type === 'vacation' && ctx.companyHolidayCounted(user, date)) {
      res.companyHoliday++;
      continue;
    }
    const part = partOf(a, date);
    res.half += 1 - part;
    res.counted += part;
    const y = yearOf(date);
    res.byYear[y] = (res.byYear[y] || 0) + part;
  }
  return res;
}

/**
 * Wie viel eines Tages (0, 0,5 oder 1) die Betriebsferien c einem Benutzer als Urlaub anrechnen.
 * Nicht angerechnet werden Wochenenden, Feiertage, Tage vor der Kontoanlage und Zeiten mit eingetragener Krankheit.
 * Überlappen sich Betriebsferien, zählt jeder Tag nur einmal.
 */
export function companyHolidayValue(user, c, date, sickAbsences, ctx) {
  if (date < c.start_date || date > c.end_date) return 0;
  if (isWeekend(date) || ctx.holiday(user, date)) return 0;
  if (ctx.companyHolidayCounted(user, date) !== c) return 0;
  let sickPart = 0;
  for (const s of sickAbsences) sickPart += partOf(s, date);
  return 1 - Math.min(1, sickPart);
}

/** Tage, die die Betriebsferien c einem Benutzer innerhalb eines Zeitraums anrechnen. */
export function companyHolidayDays(user, c, from, to, sickAbsences, ctx) {
  if (c.end_date < from || c.start_date > to) return 0;
  let sum = 0;
  for (const date of eachDay(maxISO(c.start_date, from), minISO(c.end_date, to))) sum += companyHolidayValue(user, c, date, sickAbsences, ctx);
  return sum;
}

/** Gezählte Tage einer Abwesenheit innerhalb eines Kalenderjahres. */
export function countDaysInYear(a, user, ctx, year) {
  return countDays(a, user, ctx).byYear[year] || 0;
}

/**
 * Bestimmt den Jahresanspruch: Eintrag des Jahres, sonst Anspruch des letzten früheren Jahres, sonst Standardwert.
 * rows: Einträge des Benutzers mit year <= Jahr.
 */
export function resolveEntitlement(rows, year, defaultDays) {
  let best = null;
  for (const r of rows) if (r.year <= year && (!best || r.year > best.year)) best = r;
  if (best && best.year === year) return { days: best.days, correction: best.correction, note: best.note || '', explicit: true };
  if (best) return { days: best.days, correction: 0, note: '', explicit: false };
  return { days: defaultDays, correction: 0, note: '', explicit: false };
}

/**
 * Urlaubskonto eines Benutzers für ein Jahr.
 * absences: Abwesenheiten des Benutzers, die das Jahr berühren (mindestens Urlaub und Krankheit).
 * „Genommen“ sind Tage vor heute, „geplant“ sind Tage ab heute.
 * carry: Übertrag aus dem Vorjahr. Er wird zuerst verbraucht; mit carryUntil (Verfallstag in diesem Jahr) nur durch
 * Urlaubstage bis zu diesem Tag, der Rest verfällt danach.
 */
export function quota(user, year, { absences, entitlement, today, carry = 0, carryUntil = null }, ctx) {
  const first = `${year}-01-01`;
  const last = `${year}-12-31`;
  let taken = 0;
  let planned = 0;
  let companyDays = 0;
  // Urlaubstage, die den Übertrag verbrauchen können
  let early = 0;
  const add = (date, value) => {
    if (date < today) taken += value;
    else planned += value;
    if (!carryUntil || date <= carryUntil) early += value;
  };

  for (const a of absences) {
    if (a.type !== 'vacation' || a.end_date < first || a.start_date > last) continue;
    for (const date of eachDay(maxISO(a.start_date, first), minISO(a.end_date, last))) {
      if (isWeekend(date) || ctx.holiday(user, date) || ctx.companyHolidayCounted(user, date)) continue;
      add(date, partOf(a, date));
    }
  }

  // Betriebsferien zählen als Urlaub. Krankheit an diesen Tagen wird nicht angerechnet.
  const sick = absences.filter(a => a.type === 'absent');
  for (const c of ctx.companyHolidays) {
    if (c.end_date < first || c.start_date > last) continue;
    for (const date of eachDay(maxISO(c.start_date, first), minISO(c.end_date, last))) {
      const value = companyHolidayValue(user, c, date, sick, ctx);
      if (value > 0) {
        add(date, value);
        companyDays += value;
      }
    }
  }

  const own = entitlement.days + entitlement.correction;
  const carryUsed = Math.min(carry, early);
  const carryRest = carry - carryUsed;
  const expired = Boolean(carryUntil) && today > carryUntil;
  // Was vom eigenen Jahresanspruch übrig ist (negativ = überzogen); der Übertrag deckt nur Tage bis zum Verfallstag
  const ownFree = own - (taken + planned - carryUsed);
  return {
    year,
    entitlement: entitlement.days,
    correction: entitlement.correction,
    note: entitlement.note || '',
    total: round1(own + carry - (expired ? carryRest : 0)),
    taken: round1(taken),
    planned: round1(planned),
    companyDays: round1(companyDays),
    free: round1(ownFree + (expired ? 0 : carryRest)),
    ownFree: round1(ownFree),
    carry: round1(carry),
    carryLeft: round1(expired ? 0 : carryRest),
    carryExpired: round1(expired ? carryRest : 0),
    carryUntil: carry > 0 ? carryUntil : null,
    // Was ins Folgejahr übergehen kann: ein Übertrag mit Verfallstag wird nicht noch einmal übertragen
    leftover: round1(Math.max(0, ownFree) + (carryUntil ? 0 : carryRest))
  };
}

/** Erstes Jahr, dessen Resturlaub für diesen Benutzer übertragen wird (oder null ohne Übertrag). */
export function carryBase(user, carryover) {
  if (!carryover?.enabled || carryover.firstYear == null) return null;
  return Math.max(carryover.firstYear, user.counted_from ? yearOf(user.counted_from) : carryover.firstYear);
}

/** Erstes Jahr, das für das Konto eines Jahres mitgerechnet werden muss (wegen des Übertrags). */
export function chainStart(user, year, carryover) {
  const base = carryBase(user, carryover);
  return base == null ? year : Math.min(year, base);
}

/**
 * Urlaubskonten mehrerer aufeinanderfolgender Jahre samt Übertrag: Map Jahr -> Konto für fromYear … toYear.
 *   absences         Abwesenheiten des Benutzers ab chainStart(user, toYear)
 *   entitlementRows  alle Jahresansprüche des Benutzers bis toYear
 *   carryover        Einstellung { enabled, maxDays, expiry, firstYear }
 * Der Rechenkontext muss denselben Zeitraum abdecken.
 */
export function quotaYears(user, fromYear, toYear, { absences, entitlementRows, today, defaultDays, carryover }, ctx) {
  const base = carryBase(user, carryover);
  const start = Math.min(fromYear, chainStart(user, toYear, carryover));
  const out = new Map();
  let previous = null;
  for (let year = start; year <= toYear; year++) {
    let carry = 0;
    if (base != null && previous && year - 1 >= base) carry = carryover.maxDays == null ? previous.leftover : Math.min(carryover.maxDays, previous.leftover);
    const carryUntil = carry > 0 && carryover.expiry ? `${year}-${carryover.expiry}` : null;
    previous = quota(user, year, { absences, entitlement: resolveEntitlement(entitlementRows, year, defaultDays), today, carry, carryUntil }, ctx);
    if (year >= fromYear) out.set(year, previous);
  }
  return out;
}

/** Anteil des Tages, an dem jemand laut seinen Einträgen abwesend ist (nur Arten aus AWAY_TYPES). */
export function awayPart(list, date) {
  let am = false;
  let pm = false;
  for (const a of list) {
    if (!AWAY_TYPES.has(a.type)) continue;
    const c = coverage(a, date);
    am = am || c.am;
    pm = pm || c.pm;
  }
  return (am ? 0.5 : 0) + (pm ? 0.5 : 0);
}

/**
 * Besetzung einer Abteilung an einem Datum.
 * Liefert null, wenn an dem Tag ohnehin niemand arbeitet (Wochenende, Feiertag an allen Standorten, Betriebsferien).
 */
export function staffing(members, absencesByUser, date, ctx) {
  if (isWeekend(date)) return null;
  let working = 0;
  let present = 0;
  for (const m of members) {
    if (ctx.holiday(m, date) || ctx.companyHolidayAt(m, date)) continue;
    working++;
    present += 1 - awayPart(absencesByUser.get(m.id) || [], date);
  }
  if (!working) return null;
  return { present: round1(present), working, total: members.length };
}

/**
 * Ob ein Betrachter die Personen einer Abteilung überhaupt im Kalender sieht.
 * Gruppen bilden Sichtkreise: Man sieht die eigene Abteilung, die Abteilungen der eigenen Gruppe und – wenn die
 * eigene Abteilung keiner Gruppe angehört – alle anderen Abteilungen ohne Gruppe. Ohne Gruppen sieht also jeder jeden.
 * Haupt-Admin und Teamleitung (für ihre Abteilungen) sehen unabhängig davon.
 *   managed  Set der Abteilungen, die der Betrachter verwaltet
 *   groupOf  Map Abteilung -> Gruppe (oder null)
 */
export function inSight(viewer, departmentId, managed, groupOf) {
  if (viewer.is_admin) return true;
  if (departmentId != null && managed.has(departmentId)) return true;
  if ((departmentId ?? null) === (viewer.department_id ?? null)) return true;
  return (groupOf.get(viewer.department_id) ?? null) === (groupOf.get(departmentId) ?? null);
}

/**
 * Was ein Betrachter von einer Abwesenheit sehen darf:
 * 'full' (eigener Eintrag, Teamleitung der Abteilung, Haupt-Admin), 'type' (öffentlich) oder 'busy' (privat).
 * groupOf: Map Abteilung -> Gruppe (oder null).
 */
export function visibleLevel(viewer, owner, absence, fullDeptIds, groupOf = null) {
  if (owner.id === viewer.id) return 'full';
  if (viewer.is_admin) return 'full';
  if (owner.department_id != null && fullDeptIds.has(owner.department_id)) return 'full';
  const sameDept = viewer.department_id != null && viewer.department_id === owner.department_id;
  // Abteilungen derselben Gruppe sehen einander wie die eigene Abteilung
  const viewerGroup = groupOf?.get(viewer.department_id);
  const sameGroup = viewerGroup != null && viewerGroup === groupOf.get(owner.department_id);
  return (sameDept || sameGroup ? absence.vis_dept : absence.vis_company) === 'type' ? 'type' : 'busy';
}

/** Gruppiert Abwesenheiten nach Benutzer. */
export function groupByUser(absences) {
  const map = new Map();
  for (const a of absences) {
    let list = map.get(a.user_id);
    if (!list) map.set(a.user_id, (list = []));
    list.push(a);
  }
  return map;
}
