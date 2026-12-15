// Texte, die der Server selbst erzeugt: E-Mails, Kalender-Abo, CSV-Export.
// Die Texte der Oberfläche liegen in public/js/locales.

const TEXTS = {
  de: {
    'type.vacation': 'Urlaub',
    'type.absent': 'Abwesenheit',
    'type.homeoffice': 'Homeoffice',
    'type.business_trip': 'Dienstreise',
    'type.special_leave': 'Sonderurlaub',
    'type.overtime': 'Überstundenausgleich',
    'type.company': 'Betriebsferien',
    'half.start': 'ab Mittag',
    'half.end': 'bis Mittag',
    'half.am': 'vormittags',
    'half.pm': 'nachmittags',

    'mail.greeting': 'Hallo {name},',
    'mail.created.self': '{actor} hat {type} eingetragen.',
    'mail.updated.self': '{actor} hat einen Eintrag ({type}) geändert.',
    'mail.cancelled.self': '{actor} hat einen Eintrag ({type}) storniert.',
    'mail.created.other': '{actor} hat {type} für {subject} eingetragen.',
    'mail.updated.other': '{actor} hat einen Eintrag ({type}) von {subject} geändert.',
    'mail.cancelled.other': '{actor} hat einen Eintrag ({type}) von {subject} storniert.',
    'mail.created.you': '{actor} hat {type} für dich eingetragen.',
    'mail.updated.you': '{actor} hat deinen Eintrag ({type}) geändert.',
    'mail.cancelled.you': '{actor} hat deinen Eintrag ({type}) storniert.',
    'mail.requested.self': '{actor} hat {type} beantragt. Der Antrag wartet auf deine Entscheidung.',
    'mail.approved.you': '{actor} hat deinen Antrag ({type}) genehmigt.',
    'mail.rejected.you': '{actor} hat deinen Antrag ({type}) abgelehnt.',
    'mail.subject.requested': '{type} beantragt: {who}, {range}',
    'mail.subject.approved': '{type} genehmigt: {who}, {range}',
    'mail.subject.rejected': '{type} abgelehnt: {who}, {range}',
    'mail.reason': 'Begründung',
    'ical.pending': 'beantragt',
    'csv.carry': 'Übertrag',
    'mail.subject.created': '{type} eingetragen: {who}, {range}',
    'mail.subject.updated': '{type} geändert: {who}, {range}',
    'mail.subject.cancelled': '{type} storniert: {who}, {range}',
    'mail.period': 'Zeitraum',
    'mail.before': 'Bisher',
    'mail.days': 'Arbeitstage',
    'mail.vacationDays': 'Urlaubstage',
    'mail.substitute': 'Vertretung',
    'mail.link': 'Zum Kalender: {url}',
    'mail.footer': 'Diese Benachrichtigungen lassen sich im Profil abschalten: {url}',
    'mail.invite.subject': 'Dein Zugang zum {app}',
    'mail.invite.body': 'für dich wurde ein Zugang zum {app} angelegt. Über diesen Link legst du dein Passwort fest (gültig bis {until}):\n\n{url}',
    'mail.reset.subject': 'Passwort zurücksetzen – {app}',
    'mail.reset.body': 'über diesen Link kannst du ein neues Passwort festlegen (gültig eine Stunde):\n\n{url}\n\nWenn du das nicht angefordert hast, kannst du diese Nachricht ignorieren.',
    'mail.test.subject': 'Test-E-Mail – {app}',
    'mail.test.body': 'Diese Nachricht bestätigt, dass der E-Mail-Versand des {app} funktioniert.',

    'ical.name': 'Abwesenheiten',
    'csv.name': 'Name',
    'csv.location': 'Standort',
    'csv.entitlement': 'Anspruch',
    'csv.correction': 'Korrektur',
    'csv.taken': 'Genommen',
    'csv.planned': 'Geplant',
    'csv.free': 'Frei',
    'csv.year': 'Jahr',
    'csv.department': 'Abteilung'
  },
  en: {
    'type.vacation': 'Vacation',
    'type.absent': 'Absence',
    'type.homeoffice': 'Working from home',
    'type.business_trip': 'Business trip',
    'type.special_leave': 'Special leave',
    'type.overtime': 'Time off in lieu',
    'type.company': 'Company holidays',
    'half.start': 'from noon',
    'half.end': 'until noon',
    'half.am': 'morning',
    'half.pm': 'afternoon',

    'mail.greeting': 'Hello {name},',
    'mail.created.self': '{actor} added {type}.',
    'mail.updated.self': '{actor} changed an entry ({type}).',
    'mail.cancelled.self': '{actor} cancelled an entry ({type}).',
    'mail.created.other': '{actor} added {type} for {subject}.',
    'mail.updated.other': '{actor} changed an entry ({type}) of {subject}.',
    'mail.cancelled.other': '{actor} cancelled an entry ({type}) of {subject}.',
    'mail.created.you': '{actor} added {type} for you.',
    'mail.updated.you': '{actor} changed your entry ({type}).',
    'mail.cancelled.you': '{actor} cancelled your entry ({type}).',
    'mail.requested.self': '{actor} requested {type}. The request is waiting for your decision.',
    'mail.approved.you': '{actor} approved your request ({type}).',
    'mail.rejected.you': '{actor} declined your request ({type}).',
    'mail.subject.requested': '{type} requested: {who}, {range}',
    'mail.subject.approved': '{type} approved: {who}, {range}',
    'mail.subject.rejected': '{type} declined: {who}, {range}',
    'mail.reason': 'Reason',
    'ical.pending': 'requested',
    'csv.carry': 'Carried over',
    'mail.subject.created': '{type} added: {who}, {range}',
    'mail.subject.updated': '{type} changed: {who}, {range}',
    'mail.subject.cancelled': '{type} cancelled: {who}, {range}',
    'mail.period': 'Period',
    'mail.before': 'Previously',
    'mail.days': 'Working days',
    'mail.vacationDays': 'Vacation days',
    'mail.substitute': 'Substitute',
    'mail.link': 'Open the calendar: {url}',
    'mail.footer': 'You can turn off these notifications in your profile: {url}',
    'mail.invite.subject': 'Your access to {app}',
    'mail.invite.body': 'an account for {app} has been created for you. Use this link to set your password (valid until {until}):\n\n{url}',
    'mail.reset.subject': 'Reset your password – {app}',
    'mail.reset.body': 'use this link to set a new password (valid for one hour):\n\n{url}\n\nIf you did not request this, you can ignore this message.',
    'mail.test.subject': 'Test e-mail – {app}',
    'mail.test.body': 'This message confirms that {app} can send e-mail.',

    'ical.name': 'Absences',
    'csv.name': 'Name',
    'csv.location': 'Location',
    'csv.entitlement': 'Entitlement',
    'csv.correction': 'Correction',
    'csv.taken': 'Taken',
    'csv.planned': 'Planned',
    'csv.free': 'Remaining',
    'csv.year': 'Year',
    'csv.department': 'Department'
  }
};

export function tr(locale, key, params = {}) {
  const text = (TEXTS[locale] || TEXTS.de)[key] ?? TEXTS.de[key] ?? key;
  return text.replace(/\{(\w+)\}/g, (m, name) => (name in params ? String(params[name]) : m));
}

const dateFormat = {
  de: new Intl.DateTimeFormat('de-DE', { weekday: 'short', day: 'numeric', month: 'numeric', year: 'numeric', timeZone: 'UTC' }),
  en: new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
};

export function formatDate(locale, iso) {
  return (dateFormat[locale] || dateFormat.de).format(new Date(iso + 'T00:00:00Z'));
}

/** Zeitraum als Text, z. B. „Mo., 21.12.2026 – Mi., 23.12.2026 (ab Mittag)“. */
export function formatRange(locale, a) {
  const single = a.start_date === a.end_date;
  let text = single ? formatDate(locale, a.start_date) : `${formatDate(locale, a.start_date)} – ${formatDate(locale, a.end_date)}`;
  const notes = [];
  if (single) {
    if (a.start_half) notes.push(tr(locale, 'half.pm'));
    if (a.end_half) notes.push(tr(locale, 'half.am'));
  } else {
    if (a.start_half) notes.push(tr(locale, 'half.start'));
    if (a.end_half) notes.push(tr(locale, 'half.end'));
  }
  if (notes.length) text += ` (${notes.join(', ')})`;
  return text;
}

export function formatNumber(locale, n) {
  return new Intl.NumberFormat(locale === 'en' ? 'en-GB' : 'de-DE', { maximumFractionDigits: 1 }).format(n);
}
