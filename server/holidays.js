// Gesetzliche Feiertage in Deutschland je Bundesland.
// Die Namen der Feiertage stehen in den Sprachdateien der Oberfläche (Schlüssel "holiday.<key>").
import { addDays, toISO } from './dates.js';

export const STATES = {
  BW: 'Baden-Württemberg',
  BY: 'Bayern',
  BE: 'Berlin',
  BB: 'Brandenburg',
  HB: 'Bremen',
  HH: 'Hamburg',
  HE: 'Hessen',
  MV: 'Mecklenburg-Vorpommern',
  NI: 'Niedersachsen',
  NW: 'Nordrhein-Westfalen',
  RP: 'Rheinland-Pfalz',
  SL: 'Saarland',
  SN: 'Sachsen',
  ST: 'Sachsen-Anhalt',
  SH: 'Schleswig-Holstein',
  TH: 'Thüringen'
};

/**
 * Feiertage, die nicht im ganzen Bundesland gelten und deshalb je Standort ein- oder ausgeschaltet werden.
 * assumption:    Mariä Himmelfahrt (15.8.), in Bayern nur in Gemeinden mit überwiegend katholischer Bevölkerung
 * augsburg:      Augsburger Friedensfest (8.8.), nur im Stadtgebiet Augsburg
 * corpusChristi: Fronleichnam, in Sachsen und Thüringen nur in einzelnen Gemeinden
 */
export const LOCATION_OPTIONS = {
  assumption: { states: ['BY'], default: true },
  augsburg: { states: ['BY'], default: false },
  corpusChristi: { states: ['SN', 'TH'], default: false }
};

/** Bereinigt die Standort-Optionen auf die für das Bundesland zulässigen Schalter. */
export function normalizeOptions(state, options = {}) {
  const out = {};
  for (const [key, def] of Object.entries(LOCATION_OPTIONS)) {
    if (!def.states.includes(state)) continue;
    out[key] = typeof options?.[key] === 'boolean' ? options[key] : def.default;
  }
  return out;
}

/** Ostersonntag nach dem Verfahren von Meeus/Jones/Butcher (gregorianischer Kalender). */
export function easterSunday(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return toISO(new Date(Date.UTC(year, month - 1, day)));
}

const cache = new Map();

/**
 * Liefert die Feiertage eines Jahres als Objekt { 'YYYY-MM-DD': schluessel }.
 * state = null liefert nur die bundesweit einheitlichen Feiertage.
 */
export function holidaysFor(year, state = null, options = {}) {
  const opts = state ? normalizeOptions(state, options) : {};
  const cacheKey = `${year}|${state || '-'}|${JSON.stringify(opts)}`;
  const hit = cache.get(cacheKey);
  if (hit) return hit;

  const easter = easterSunday(year);
  const fixed = (month, day) => toISO(new Date(Date.UTC(year, month - 1, day)));
  const inState = (...list) => state != null && list.includes(state);
  const h = {};

  h[fixed(1, 1)] = 'newYear';
  if (inState('BW', 'BY', 'ST')) h[fixed(1, 6)] = 'epiphany';
  if ((inState('BE') && year >= 2019) || (inState('MV') && year >= 2023)) h[fixed(3, 8)] = 'womensDay';
  h[addDays(easter, -2)] = 'goodFriday';
  if (inState('BB')) h[easter] = 'easterSunday';
  h[addDays(easter, 1)] = 'easterMonday';
  h[fixed(5, 1)] = 'labourDay';
  // Einmaliger Feiertag in Berlin: 80. Jahrestag des Kriegsendes
  if (inState('BE') && year === 2025) h[fixed(5, 8)] = 'liberationDay';
  h[addDays(easter, 39)] = 'ascension';
  if (inState('BB')) h[addDays(easter, 49)] = 'whitSunday';
  h[addDays(easter, 50)] = 'whitMonday';
  if (inState('BW', 'BY', 'HE', 'NW', 'RP', 'SL') || opts.corpusChristi) h[addDays(easter, 60)] = 'corpusChristi';
  if (opts.augsburg) h[fixed(8, 8)] = 'peaceFestival';
  if (inState('SL') || opts.assumption) h[fixed(8, 15)] = 'assumption';
  if (inState('TH') && year >= 2019) h[fixed(9, 20)] = 'childrensDay';
  h[fixed(10, 3)] = 'germanUnity';
  if (inState('BB', 'MV', 'SN', 'ST', 'TH') || (inState('HB', 'HH', 'NI', 'SH') && year >= 2018)) h[fixed(10, 31)] = 'reformation';
  if (inState('BW', 'BY', 'NW', 'RP', 'SL')) h[fixed(11, 1)] = 'allSaints';
  if (inState('SN')) {
    // Buß- und Bettag: Mittwoch vor dem 23. November
    let d = fixed(11, 22);
    while (new Date(d + 'T00:00:00Z').getUTCDay() !== 3) d = addDays(d, -1);
    h[d] = 'repentance';
  }
  h[fixed(12, 25)] = 'christmas1';
  h[fixed(12, 26)] = 'christmas2';

  cache.set(cacheKey, h);
  return h;
}
