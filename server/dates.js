// Datumsfunktionen auf ISO-Zeichenketten (YYYY-MM-DD), unabhängig von Zeitzone und Sommerzeit.
const MS_DAY = 86400000;

export function isISODate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export const fromISO = s => new Date(s + 'T00:00:00Z');
export const toISO = d => d.toISOString().slice(0, 10);
/** Fortlaufende Tagesnummer (Tage seit 1970-01-01). */
export const dayIndex = s => Math.round(fromISO(s).getTime() / MS_DAY);
export const addDays = (s, n) => toISO(new Date(fromISO(s).getTime() + n * MS_DAY));
export const diffDays = (a, b) => dayIndex(b) - dayIndex(a);
/** 0 = Sonntag … 6 = Samstag */
export const weekday = s => fromISO(s).getUTCDay();
export const isWeekend = s => {
  const w = weekday(s);
  return w === 0 || w === 6;
};
export const yearOf = s => Number(s.slice(0, 4));
export const maxISO = (a, b) => (a > b ? a : b);
export const minISO = (a, b) => (a < b ? a : b);

export function* eachDay(a, b) {
  for (let i = dayIndex(a), e = dayIndex(b); i <= e; i++) yield toISO(new Date(i * MS_DAY));
}

/** Heutiges Datum in der Zeitzone der Anwendung. */
export function todayISO(timeZone = 'Europe/Berlin', now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
