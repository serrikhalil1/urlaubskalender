// Kalender-Abo: eigene Abwesenheiten als iCalendar-Datei (für Outlook, Google- und Apple-Kalender).
import express from 'express';
import { addDays, eachDay, isWeekend } from '../dates.js';
import { fail } from '../http.js';
import { tr } from '../i18n.js';
import { USER_COLS, loadAbsences, loadContext } from '../repo.js';
import { companyHolidayValue } from '../rules.js';

const esc = text => String(text).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r\n|\r|\n/g, '\\n');
const compact = iso => iso.replace(/-/g, '');

/** Zeilen nach RFC 5545 auf höchstens 75 Bytes umbrechen. */
function fold(line) {
  const bytes = Buffer.from(line, 'utf8');
  if (bytes.length <= 75) return line;
  const parts = [];
  let chunk = '';
  let size = 0;
  for (const ch of line) {
    const len = Buffer.byteLength(ch, 'utf8');
    if (size + len > (parts.length ? 74 : 75)) {
      parts.push(chunk);
      chunk = '';
      size = 0;
    }
    chunk += ch;
    size += len;
  }
  parts.push(chunk);
  return parts.join('\r\n ');
}

export function icalRoutes(app) {
  const { db, config, settings } = app;
  const r = express.Router();
  const host = new URL(config.baseUrl).hostname;

  r.get('/:token.ics', async (req, res) => {
    const token = String(req.params.token || '');
    if (token.length < 16 || token.length > 100) fail(404, 'not_found');
    const user = await db.one(`SELECT ${USER_COLS} FROM users u WHERE u.ical_token = $1 AND u.active`, [token]);
    if (!user) fail(404, 'not_found');
    const lc = user.locale;
    const from = addDays(req.today, -365);
    const to = addDays(req.today, 730);
    const [absences, ctx, s] = await Promise.all([loadAbsences(db, { from, to, userIds: [user.id] }), loadContext(db, from, to), settings.get()]);
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Urlaubskalender//DE', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', `X-WR-CALNAME:${esc(`${s.appearance.appName} – ${tr(lc, 'ical.name')}`)}`];
    const event = (uid, start, endInclusive, summary) => {
      lines.push('BEGIN:VEVENT', `UID:${uid}@${host}`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${compact(start)}`, `DTEND;VALUE=DATE:${compact(addDays(endInclusive, 1))}`, `SUMMARY:${esc(summary)}`, 'TRANSP:OPAQUE', 'END:VEVENT');
    };

    for (const a of absences) {
      let summary = tr(lc, `type.${a.type}`);
      const notes = [];
      if (a.start_date === a.end_date) {
        if (a.start_half) notes.push(tr(lc, 'half.pm'));
        if (a.end_half) notes.push(tr(lc, 'half.am'));
      } else {
        if (a.start_half) notes.push(tr(lc, 'half.start'));
        if (a.end_half) notes.push(tr(lc, 'half.end'));
      }
      if (a.status === 'pending') notes.push(tr(lc, 'ical.pending'));
      if (notes.length) summary += ` (${notes.join(', ')})`;
      event(`absence-${a.id}`, a.start_date, a.end_date, summary);
    }

    // Betriebsferien, soweit sie für den Benutzer gelten
    const sick = absences.filter(a => a.type === 'absent');
    for (const c of ctx.companyHolidays) {
      if (c.department_id != null && c.department_id !== user.department_id) continue;
      const days = [...eachDay(c.start_date, c.end_date)].filter(d => !isWeekend(d) && companyHolidayValue(user, c, d, sick, ctx) > 0);
      if (days.length) event(`company-${c.id}`, c.start_date, c.end_date, `${tr(lc, 'type.company')}: ${c.name}`);
    }

    lines.push('END:VCALENDAR');
    res.set({ 'Content-Type': 'text/calendar; charset=utf-8', 'Cache-Control': 'private, max-age=300' });
    res.send(lines.map(fold).join('\r\n') + '\r\n');
  });

  return r;
}
