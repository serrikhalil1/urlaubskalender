// Beispieldaten zum Ausprobieren (npm run seed:demo). Legt nur in einer leeren Datenbank etwas an.
// Alle Namen sind erfunden. Die Zeiträume richten sich nach der aktuellen Woche.
import { addDays, isWeekend, todayISO, weekday, yearOf } from '../server/dates.js';
import { holidaysFor } from '../server/holidays.js';
import { hashPassword, randomToken } from '../server/security.js';

export const DEMO_PASSWORD = 'urlaub-demo-2026';

const LOCATIONS = [
  ['KA', 'Karlsruhe', 'BW'],
  ['HH', 'Hamburg', 'HH'],
  ['MU', 'München', 'BY']
];
const DEPARTMENTS = [
  ['vt', 'Vertrieb', 5],
  ['en', 'Entwicklung', 3],
  ['pr', 'Produktion', 4],
  ['pe', 'Personal', 1]
];
// Kürzel, Vorname, Nachname, Abteilung, Standort, Teamleitung?, Jahresanspruch, bereits genommene Urlaubstage
const PEOPLE = [
  ['lh', 'Lena', 'Hartmann', 'vt', 'KA', true, 30, 15],
  ['jb', 'Jonas', 'Becker', 'vt', 'KA', false, 30, 20],
  ['ad', 'Aylin', 'Demir', 'vt', 'HH', false, 30, 22],
  ['mv', 'Markus', 'Vogel', 'vt', 'KA', true, 30, 18],
  ['sk', 'Sophie', 'Krüger', 'vt', 'MU', false, 28, 12],
  ['tl', 'Tobias', 'Lang', 'vt', 'HH', false, 30, 17],
  ['na', 'Nina', 'Albrecht', 'vt', 'KA', false, 30, 24],
  ['ds', 'David', 'Schuster', 'en', 'MU', true, 30, 14],
  ['kw', 'Katharina', 'Weiß', 'en', 'KA', false, 30, 21],
  ['fb', 'Felix', 'Braun', 'en', 'MU', false, 30, 19],
  ['mp', 'Mira', 'Petrović', 'en', 'KA', false, 28, 16],
  ['og', 'Oliver', 'Graf', 'en', 'HH', false, 30, 23],
  ['hs', 'Hannah', 'Simon', 'en', 'MU', false, 30, 20],
  ['sw', 'Stefan', 'Wolff', 'pr', 'KA', true, 30, 19],
  ['ey', 'Elif', 'Yılmaz', 'pr', 'KA', false, 30, 18],
  ['pn', 'Patrick', 'Neumann', 'pr', 'KA', false, 30, 22],
  ['cf', 'Carina', 'Fuchs', 'pr', 'KA', false, 30, 25],
  ['dm', 'Dennis', 'Maier', 'pr', 'KA', false, 30, 16],
  ['jr', 'Julia', 'Roth', 'pr', 'KA', false, 30, 20],
  ['bl', 'Birgit', 'Lorenz', 'pe', 'KA', true, 30, 19],
  ['si', 'Simon', 'Kaiser', 'pe', 'HH', false, 30, 24],
  ['le', 'Laura', 'Engel', 'pe', 'MU', false, 30, 22]
];
// Kürzel, Art, erster Tag, letzter Tag (Tage ab Montag der aktuellen Woche), Abteilung sieht, Firma sieht, Zusatz
const ABSENCES = [
  ['lh', 'homeoffice', 2, 3, 'type', 'busy'],
  ['lh', 'vacation', 11, 11, 'type', 'busy', { startHalf: true }],
  ['jb', 'vacation', 21, 23, 'type', 'type', { substitute: 'ad' }],
  ['ad', 'business_trip', 8, 10, 'type', 'type'],
  ['mv', 'absent', 1, 4, 'busy', 'busy'],
  ['sk', 'vacation', 3, 9, 'type', 'type', { substitute: 'jb' }],
  ['tl', 'overtime', 4, 4, 'type', 'busy'],
  ['tl', 'vacation', 21, 24, 'busy', 'busy'],
  ['na', 'special_leave', 10, 11, 'busy', 'busy'],
  ['ds', 'vacation', 21, 39, 'type', 'type', { substitute: 'kw' }],
  ['kw', 'homeoffice', 7, 11, 'type', 'type'],
  ['fb', 'absent', 9, 10, 'busy', 'busy'],
  ['mp', 'homeoffice', 1, 2, 'type', 'type'],
  ['mp', 'vacation', 23, 24, 'type', 'type'],
  ['og', 'business_trip', 14, 16, 'type', 'type'],
  ['og', 'overtime', 18, 18, 'type', 'busy', { endHalf: true }],
  ['hs', 'vacation', 0, 4, 'type', 'busy'],
  ['sw', 'vacation', 7, 11, 'type', 'type'],
  ['ey', 'vacation', 21, 24, 'type', 'type'],
  ['pn', 'absent', 2, 3, 'busy', 'busy'],
  ['cf', 'special_leave', 17, 17, 'type', 'busy'],
  ['dm', 'vacation', 14, 18, 'type', 'type'],
  ['jr', 'overtime', 4, 4, 'type', 'type'],
  ['bl', 'vacation', 22, 24, 'type', 'type'],
  ['si', 'homeoffice', 1, 4, 'type', 'type'],
  ['le', 'business_trip', 9, 9, 'type', 'type'],
  ['ad', 'vacation', 35, 39, 'type', 'type'],
  ['kw', 'vacation', 35, 36, 'type', 'type'],
  ['og', 'vacation', 42, 46, 'type', 'type']
];

/** Erster Montag ab einem Datum. */
const firstMonday = iso => addDays(iso, (8 - weekday(iso)) % 7);

/** Letzter Tag eines Zeitraums, der ab start genau n Arbeitstage (ohne Wochenenden und Feiertage) enthält. */
function endAfterWorkdays(start, n, state) {
  let date = start;
  let left = n;
  for (;;) {
    if (!isWeekend(date) && !holidaysFor(yearOf(date), state)[date]) left--;
    if (left <= 0) return date;
    date = addDays(date, 1);
  }
}

const email = (first, last) =>
  `${first}.${last}`
    .toLowerCase()
    .normalize('NFKD')
    .replace(/ß/g, 'ss')
    .replace(/ı/g, 'i')
    .replace(/[^a-z.]/g, '') + '@example.de';

export async function seedDemo({ db, app }, log = console.log) {
  const { config } = app;
  if ((await db.one('SELECT count(*)::int AS n FROM users')).n > 0) {
    log('Beispieldaten: übersprungen, die Datenbank enthält bereits Benutzer.');
    return false;
  }
  const today = config.fixedToday || todayISO(config.timezone);
  const monday = addDays(today, -((weekday(today) + 6) % 7));
  const year = yearOf(today);
  const hash = await hashPassword(DEMO_PASSWORD);

  await db.tx(async q => {
    const loc = {};
    for (const [key, name, state] of LOCATIONS) loc[key] = (await q.one('INSERT INTO locations (name, state) VALUES ($1, $2) RETURNING id', [name, state])).id;
    const dept = {};
    for (const [key, name, min] of DEPARTMENTS) dept[key] = (await q.one('INSERT INTO departments (name, min_staff) VALUES ($1, $2) RETURNING id', [name, min])).id;

    // Die Konten gelten als zu Jahresbeginn angelegt, damit Betriebsferien des laufenden Jahres angerechnet werden.
    const createdAt = `${year}-01-02T08:00:00Z`;
    const user = {};
    const insertUser = (first, last, mail, isAdmin, d, l) =>
      q.one(
        `INSERT INTO users (email, first_name, last_name, password_hash, is_admin, department_id, location_id, ical_token, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [mail, first, last, hash, isAdmin, d, l, randomToken(24), createdAt]
      );
    await insertUser('Petra', 'Admin', 'admin@example.de', true, dept.pe, loc.KA);
    for (const [key, first, last, d, l, lead, days, taken] of PEOPLE) {
      user[key] = (await insertUser(first, last, email(first, last), false, dept[d], loc[l])).id;
      if (lead) await q.query('INSERT INTO department_leads (department_id, user_id) VALUES ($1, $2)', [dept[d], user[key]]);
      await q.query('INSERT INTO entitlements (user_id, year, days) VALUES ($1, $2, $3)', [user[key], year, days]);
      // Urlaub früher im Jahr, damit die Konten realistisch aussehen: bis zu 10 Tage im August, 5 im Mai, der Rest im März
      const state = LOCATIONS.find(x => x[0] === l)[2];
      let left = taken;
      for (const [month, max] of [[8, 10], [5, 5], [3, 15]]) {
        const n = Math.min(left, max);
        if (n <= 0) continue;
        const start = firstMonday(`${year}-${String(month).padStart(2, '0')}-02`);
        await q.query(
          `INSERT INTO absences (user_id, type, start_date, end_date, vis_dept, vis_company, created_by) VALUES ($1, 'vacation', $2, $3, 'type', 'busy', $1)`,
          [user[key], start, endAfterWorkdays(start, n, state)]
        );
        left -= n;
      }
    }

    for (const [key, type, a, b, vd, vc, extra = {}] of ABSENCES) {
      await q.query(
        `INSERT INTO absences (user_id, type, start_date, end_date, start_half, end_half, substitute_id, vis_dept, vis_company, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $1)`,
        [user[key], type, addDays(monday, a), addDays(monday, b), Boolean(extra.startHalf), Boolean(extra.endHalf), extra.substitute ? user[extra.substitute] : null, vd, vc]
      );
    }

    await q.query('INSERT INTO blocks (name, start_date, end_date, department_id) VALUES ($1, $2, $3, $4)', ['Jahresabschluss', addDays(monday, 14), addDays(monday, 18), dept.vt]);
    await q.query('INSERT INTO company_holidays (name, start_date, end_date, department_id) VALUES ($1, $2, $3, NULL)', ['Betriebsferien', addDays(monday, 28), addDays(monday, 31)]);
  });

  app.state.setupCode = null;
  log(`\n  Beispieldaten angelegt (${PEOPLE.length + 1} Benutzer). Passwort für alle Konten: ${DEMO_PASSWORD}`);
  log('    Haupt-Admin:  admin@example.de');
  log('    Teamleitung:  lena.hartmann@example.de (Vertrieb)');
  log('    Mitarbeiter:  jonas.becker@example.de (Vertrieb)\n');
  return true;
}
