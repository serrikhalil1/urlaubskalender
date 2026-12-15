// Gemeinsame Helfer für die Schnittstelle: Fehler, Eingabeprüfung, Cookies.
import { isISODate } from './dates.js';

export class HttpError extends Error {
  constructor(status, code, details) {
    super(code);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const fail = (status, code, details) => {
  throw new HttpError(status, code, details);
};

const invalid = field => fail(400, 'invalid_input', { field });

/** Eingabeprüfungen. Jede Funktion liefert den bereinigten Wert oder wirft einen Fehler 400. */
export const check = {
  string(value, field, { min = 1, max = 200 } = {}) {
    if (typeof value !== 'string') invalid(field);
    const s = value.trim();
    if (s.length < min || s.length > max) invalid(field);
    return s;
  },
  optionalString(value, field, { max = 200 } = {}) {
    if (value == null || value === '') return '';
    return check.string(value, field, { min: 0, max });
  },
  email(value, field = 'email') {
    const s = check.string(value, field, { min: 3, max: 254 }).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) invalid(field);
    return s;
  },
  bool(value, field) {
    if (typeof value !== 'boolean') invalid(field);
    return value;
  },
  int(value, field, { min = -2147483648, max = 2147483647 } = {}) {
    const n = typeof value === 'string' && /^-?\d+$/.test(value) ? Number(value) : value;
    if (!Number.isInteger(n) || n < min || n > max) invalid(field);
    return n;
  },
  /** Zahl mit höchstens einer Nachkommastelle in Schritten von 0,5 (Urlaubstage). */
  days(value, field, { min = 0, max = 366 } = {}) {
    const n = typeof value === 'string' ? Number(value.replace(',', '.')) : value;
    if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max || Math.round(n * 2) !== n * 2) invalid(field);
    return n;
  },
  id(value, field) {
    return check.int(value, field, { min: 1, max: Number.MAX_SAFE_INTEGER });
  },
  optionalId(value, field) {
    if (value == null || value === '') return null;
    return check.id(value, field);
  },
  date(value, field) {
    // nur plausible Jahre: hält Berechnungen und Zwischenspeicher (Feiertage) in Grenzen
    if (!isISODate(value) || value < '2000-01-01' || value > '2100-12-31') invalid(field);
    return value;
  },
  oneOf(value, field, allowed) {
    if (!allowed.includes(value)) invalid(field);
    return value;
  },
  color(value, field) {
    if (typeof value !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(value)) invalid(field);
    return value.toUpperCase();
  },
  /** Zeitraum mit Start <= Ende und begrenzter Länge. */
  range(start, end, { maxDays = 366 } = {}) {
    check.date(start, 'start');
    check.date(end, 'end');
    if (end < start) invalid('end');
    const span = (Date.parse(end) - Date.parse(start)) / 86400000 + 1;
    if (span > maxDays) fail(400, 'range_too_long', { maxDays });
    return { start, end };
  }
};

export function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    if (!key || key in out) continue;
    try {
      out[key] = decodeURIComponent(part.slice(idx + 1).trim());
    } catch {
      /* fehlerhaft kodierte Cookies ignorieren */
    }
  }
  return out;
}

/** Voller Anzeigename eines Benutzers. */
export const fullName = u => `${u.first_name} ${u.last_name}`.trim();
