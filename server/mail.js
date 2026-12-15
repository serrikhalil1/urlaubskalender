// E-Mail-Versand über eine Warteschlange in der Datenbank (mit Wiederholungsversuchen).
import nodemailer from 'nodemailer';
import { fullName } from './http.js';
import { formatNumber, formatRange, tr } from './i18n.js';

// Wartezeit vor dem nächsten Versuch (Minuten) nach dem 1., 2., … Fehlschlag
const BACKOFF_MINUTES = [1, 5, 30, 120, 720];

export function createMailer({ db, settings, config, transportFactory = null }) {
  let timer = null;
  let current = null;

  /** Erzeugt den SMTP-Zugang aus den Einstellungen (oder null, wenn der Versand aus ist). */
  async function transport(override = null) {
    const mail = override || (await settings.get()).mail;
    if (!override && !mail.enabled) return null;
    if (!mail.host || !mail.from) return null;
    if (transportFactory) return transportFactory(mail);
    const password = override?.plainPassword ?? (await settings.mailPassword());
    return nodemailer.createTransport({
      host: mail.host,
      port: mail.port,
      secure: mail.security === 'tls',
      requireTLS: mail.security === 'starttls',
      ignoreTLS: mail.security === 'none',
      auth: mail.user ? { user: mail.user, pass: password } : undefined,
      connectionTimeout: 15000,
      greetingTimeout: 15000,
      socketTimeout: 30000
    });
  }

  async function enabled() {
    const mail = (await settings.get()).mail;
    return Boolean(mail.enabled && mail.host && mail.from);
  }

  /** Legt eine Nachricht in die Warteschlange. Ohne eingerichteten Versand passiert nichts. */
  async function enqueue(message, q = db) {
    if (!(await enabled())) return false;
    await q.query('INSERT INTO mail_outbox (to_addr, subject, body) VALUES ($1, $2, $3)', [message.to, message.subject, message.body]);
    return true;
  }

  /** Versendet fällige Nachrichten. Läuft bereits ein Durchgang, wird dessen Ende abgewartet. */
  function flush() {
    if (!current) {
      current = sendDue().finally(() => {
        current = null;
      });
    }
    return current;
  }

  async function sendDue() {
    try {
      const tp = await transport();
      if (!tp) return;
      const from = (await settings.get()).mail.from;
      const due = await db.many('SELECT id, to_addr, subject, body, attempts FROM mail_outbox WHERE sent_at IS NULL AND attempts < 6 AND next_try_at <= now() ORDER BY id LIMIT 25');
      for (const m of due) {
        try {
          await tp.sendMail({ from, to: m.to_addr, subject: m.subject, text: m.body });
          // Der Text kann Einmal-Links enthalten: nach dem Versand nicht in der Datenbank (und in Sicherungen) aufbewahren
          await db.query("UPDATE mail_outbox SET sent_at = now(), attempts = attempts + 1, last_error = NULL, body = '' WHERE id = $1", [m.id]);
        } catch (err) {
          const wait = BACKOFF_MINUTES[Math.min(m.attempts, BACKOFF_MINUTES.length - 1)];
          await db.query("UPDATE mail_outbox SET attempts = attempts + 1, last_error = $2, next_try_at = now() + $3 * interval '1 minute' WHERE id = $1", [m.id, String(err.message).slice(0, 500), wait]);
          console.error(`E-Mail an ${m.to_addr} fehlgeschlagen (Versuch ${m.attempts + 1}): ${err.message}`);
        }
      }
    } catch (err) {
      console.error('E-Mail-Versand:', err.message);
    }
  }

  /** Sendet sofort (für die Test-E-Mail); wirft bei Fehlern. */
  async function sendNow({ to, subject, body }, override = null) {
    const mail = override || (await settings.get()).mail;
    const tp = await transport(override || { ...mail, enabled: true });
    if (!tp) throw new Error('E-Mail-Versand ist nicht eingerichtet.');
    await tp.sendMail({ from: mail.from, to, subject, text: body });
  }

  /**
   * Benachrichtigt nach einer Änderung an einer Abwesenheit:
   * die Teamleitung der Abteilung (bei jeder Änderung) und den Betroffenen (wenn jemand anderes geändert hat).
   */
  async function notifyAbsence({ action, actor, target, absence, before = null, counted, substituteName = null, note = '', onlyTarget = false }) {
    if (!(await enabled())) return;
    const recipients = new Map();
    if (target.id !== actor.id && target.active && target.notify_own) recipients.set(target.id, { user: target, role: 'you' });
    if (target.department_id != null && !onlyTarget) {
      const leads = await db.many(
        `SELECT u.id, u.email, u.first_name, u.last_name, u.locale FROM department_leads dl JOIN users u ON u.id = dl.user_id
         WHERE dl.department_id = $1 AND u.active AND u.notify_dept`,
        [target.department_id]
      );
      for (const lead of leads) {
        if (lead.id === actor.id || recipients.has(lead.id)) continue;
        recipients.set(lead.id, { user: lead, role: actor.id === target.id ? 'self' : 'other' });
      }
    }
    const appName = (await settings.get()).appearance.appName;
    const baseUrl = await settings.baseUrl();
    for (const { user, role } of recipients.values()) {
      const lc = user.locale;
      const type = tr(lc, `type.${absence.type}`);
      const params = { actor: fullName(actor), subject: fullName(target), type };
      const lines = [tr(lc, 'mail.greeting', { name: user.first_name }), '', tr(lc, `mail.${action}.${role}`, params), ''];
      lines.push(`  ${tr(lc, 'mail.period')}: ${formatRange(lc, absence)}`);
      if (before && (before.start_date !== absence.start_date || before.end_date !== absence.end_date || before.start_half !== absence.start_half || before.end_half !== absence.end_half)) {
        lines.push(`  ${tr(lc, 'mail.before')}: ${formatRange(lc, before)}`);
      }
      if (counted != null) lines.push(`  ${tr(lc, absence.type === 'vacation' ? 'mail.vacationDays' : 'mail.days')}: ${formatNumber(lc, counted)}`);
      if (substituteName) lines.push(`  ${tr(lc, 'mail.substitute')}: ${substituteName}`);
      if (note) lines.push(`  ${tr(lc, 'mail.reason')}: ${note}`);
      lines.push('', tr(lc, 'mail.link', { url: `${baseUrl}/` }), '', '-- ', appName, tr(lc, 'mail.footer', { url: `${baseUrl}/profil` }));
      await enqueue({
        to: user.email,
        subject: tr(lc, `mail.subject.${action}`, { type, who: fullName(target), range: formatRange(lc, absence) }),
        body: lines.join('\n')
      });
    }
    flush();
  }

  return {
    enabled,
    enqueue,
    flush,
    sendNow,
    notifyAbsence,
    start() {
      if (timer) return;
      timer = setInterval(flush, 30000);
      timer.unref();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    }
  };
}
