// Sprache der Oberfläche (Deutsch, Englisch) und Datums-/Zahlenformate.
import de from './locales/de.js';

let dict = de;
let locale = 'de';

export const getLocale = () => locale;

export async function setLocale(next) {
  locale = next === 'en' ? 'en' : 'de';
  dict = locale === 'en' ? (await import('./locales/en.js')).default : de;
  document.documentElement.lang = locale;
  try {
    localStorage.setItem('uk.locale', locale);
  } catch {
    /* Speicher nicht verfügbar */
  }
}

/** Sprache vor der Anmeldung: zuletzt gewählte, sonst die des Browsers. */
export function preferredLocale() {
  try {
    const saved = localStorage.getItem('uk.locale');
    if (saved === 'de' || saved === 'en') return saved;
  } catch {
    /* Speicher nicht verfügbar */
  }
  return (navigator.language || 'de').toLowerCase().startsWith('de') ? 'de' : 'en';
}

const fill = (text, params) => (params ? text.replace(/\{(\w+)\}/g, (m, key) => (key in params ? String(params[key]) : m)) : text);

/** Übersetzt einen Schlüssel; {name} wird durch params.name ersetzt. */
export function t(key, params) {
  const text = dict[key] ?? de[key];
  return text == null ? key : fill(text, params);
}

/** Wie t(), wählt aber je nach Anzahl die Einzahl (.one) oder Mehrzahl (.other). {n} ist die formatierte Zahl. */
export function tn(key, n, params = {}) {
  return t(`${key}.${n === 1 ? 'one' : 'other'}`, { ...params, n: fmtNum(n) });
}

export const has = key => key in dict || key in de;

// ---------- Zahlen und Datum ----------
export const fmtNum = n => new Intl.NumberFormat(locale === 'en' ? 'en-GB' : 'de-DE', { maximumFractionDigits: 1 }).format(n);

const parts = iso => ({ y: Number(iso.slice(0, 4)), m: Number(iso.slice(5, 7)), d: Number(iso.slice(8, 10)) });
export const toDate = iso => new Date(iso + 'T00:00:00Z');
export const toISO = date => date.toISOString().slice(0, 10);
export const addDays = (iso, n) => toISO(new Date(toDate(iso).getTime() + n * 86400000));
export const diffDays = (a, b) => Math.round((toDate(b) - toDate(a)) / 86400000);
export const weekday = iso => toDate(iso).getUTCDay();
export const isWeekend = iso => weekday(iso) % 6 === 0;
export const mondayOf = iso => addDays(iso, -((weekday(iso) + 6) % 7));
export const monthStart = iso => iso.slice(0, 8) + '01';
export const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
export const monthEnd = iso => {
  const { y, m } = parts(iso);
  return `${iso.slice(0, 8)}${String(daysInMonth(y, m)).padStart(2, '0')}`;
};
export const addMonths = (iso, n) => {
  const { y, m } = parts(iso);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return toISO(d);
};

export function isoWeek(iso) {
  const d = toDate(iso);
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  return Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
}

export const weekdayShort = iso => dict.weekdays[weekday(iso)];
/** Kurzname eines Wochentags (0 = Sonntag … 6 = Samstag). */
export const weekdayLabel = index => dict.weekdays[index];
export const monthName = m => dict.months[m - 1];
export const monthShort = m => dict.monthsShort[m - 1];

/** Tag und Monat, z. B. „21.12.“ bzw. „21 Dec“. */
export function fmtDay(iso) {
  const { m, d } = parts(iso);
  return locale === 'en' ? `${d} ${monthShort(m)}` : `${d}.${m}.`;
}

/** Datum mit Wochentag, z. B. „Mo 21.12.2026“ bzw. „Mon 21 Dec 2026“. */
export function fmtDate(iso, { weekday: wd = true, year = true } = {}) {
  const { y } = parts(iso);
  const core = locale === 'en' ? `${fmtDay(iso)}${year ? ` ${y}` : ''}` : `${fmtDay(iso)}${year ? y : ''}`;
  return wd ? `${weekdayShort(iso)} ${core}` : core;
}

/** Ausgeschriebenes Datum ohne Jahr, z. B. „Mittwoch, 2. Dezember“ bzw. „Wednesday, 2 December“. */
export function fmtLongDate(iso) {
  const { m, d } = parts(iso);
  const day = dict.weekdaysLong[weekday(iso)];
  return locale === 'en' ? `${day}, ${d} ${monthName(m)}` : `${day}, ${d}. ${monthName(m)}`;
}

/** Zeitraum, z. B. „Mo 21.12. – Do 24.12.2026“. */
export function fmtRange(start, end) {
  if (start === end) return fmtDate(start);
  return `${fmtDate(start, { year: start.slice(0, 4) !== end.slice(0, 4) })} – ${fmtDate(end)}`;
}

/** Zeitpunkt eines Protokolleintrags, z. B. „Heute, 08:42“ oder „30.11., 11:20“. */
export function fmtWhen(isoTimestamp, todayISO) {
  const date = new Date(isoTimestamp);
  const tz = 'Europe/Berlin';
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
  const time = new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : 'de-DE', { timeZone: tz, hour: '2-digit', minute: '2-digit' }).format(date);
  if (day === todayISO) return `${t('time.today')}, ${time}`;
  if (day === addDays(todayISO, -1)) return `${t('time.yesterday')}, ${time}`;
  return `${fmtDate(day, { weekday: false, year: day.slice(0, 4) !== todayISO.slice(0, 4) })}, ${time}`;
}
