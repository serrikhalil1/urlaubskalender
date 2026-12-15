// Öffentliche Angaben, Ersteinrichtung, Anmeldung (lokal und per Single Sign-on), Passwort-Links.
import express from 'express';
import { HttpError, check, fail } from '../http.js';
import { formatDate, tr } from '../i18n.js';
import { audit } from '../repo.js';
import { MIN_PASSWORD_LENGTH, clientKey, createLimiter, hashPassword, randomToken, safeEqual, sha256, verifyPassword } from '../security.js';
import { createSession, destroySession, requireAuth } from '../sessions.js';

export function checkPassword(value) {
  if (typeof value !== 'string' || value.length < MIN_PASSWORD_LENGTH || value.length > 200) fail(400, 'password_too_short', { min: MIN_PASSWORD_LENGTH });
  return value;
}

/** Erzeugt einen Einmal-Link zum Setzen des Passworts (Einladung: 7 Tage, Zurücksetzen: 1 Stunde). */
export async function issuePasswordLink({ db, settings }, userId, kind) {
  const hours = kind === 'invite' ? 7 * 24 : 1;
  const token = randomToken(32);
  await db.query('DELETE FROM password_tokens WHERE user_id = $1 AND kind = $2', [userId, kind]);
  const row = await db.one("INSERT INTO password_tokens (id, user_id, kind, expires_at) VALUES ($1, $2, $3, now() + $4 * interval '1 hour') RETURNING expires_at", [sha256(token), userId, kind, hours]);
  return { url: `${await settings.baseUrl()}/passwort/${token}`, expiresAt: row.expires_at };
}

/** Nur Pfade der eigenen Anwendung als Rücksprungziel zulassen. */
function safeReturnTo(value) {
  return typeof value === 'string' && /^\/(?![/\\])[\w\-./?=&%]*$/.test(value) ? value : '/';
}

export function authRoutes(app) {
  const { db, config, settings, mailer, oidc } = app;
  const r = express.Router();
  const perAccount = createLimiter(db, { name: 'account', limit: 10, windowMs: 10 * 60 * 1000 });
  const perAddress = createLimiter(db, { name: 'address', limit: 60, windowMs: 10 * 60 * 1000 });
  // Unabhängig vom Absender: Wer von vielen Adressen aus dasselbe Konto durchprobiert, wird trotzdem gebremst
  const perAccountAny = createLimiter(db, { name: 'account-any', limit: 30, windowMs: 15 * 60 * 1000 });
  const perResetAddress = createLimiter(db, { name: 'reset', limit: 3, windowMs: 15 * 60 * 1000 });
  let dummyHash = null;

  const userCount = async (q = db) => (await q.one('SELECT count(*)::int AS n FROM users')).n;

  r.get('/public', async (req, res) => {
    const s = await settings.get();
    const logo = await db.one("SELECT extract(epoch FROM updated_at)::bigint AS version FROM assets WHERE key = 'logo'");
    const o = s.auth.oidc;
    res.json({
      appName: s.appearance.appName,
      accent: s.appearance.accent,
      logoVersion: logo ? logo.version : null,
      setupRequired: (await userCount()) === 0,
      auth: { local: s.auth.localEnabled, oidc: Boolean(o.enabled && o.issuer && o.clientId), oidcLabel: o.buttonLabel || '' },
      mail: await mailer.enabled(),
      minPasswordLength: MIN_PASSWORD_LENGTH
    });
  });

  // Firmenlogo. Die Sandbox-Richtlinie verhindert, dass ein hochgeladenes SVG beim direkten Aufruf Skripte ausführt.
  r.get('/public/logo', async (req, res) => {
    const logo = await db.one("SELECT mime, data FROM assets WHERE key = 'logo'");
    if (!logo) fail(404, 'not_found');
    res.set({
      'Content-Type': logo.mime,
      'Cache-Control': 'public, max-age=31536000, immutable',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      'X-Content-Type-Options': 'nosniff'
    });
    res.send(logo.data);
  });

  // Ersteinrichtung: legt den ersten Haupt-Admin an. Der Code steht beim Start im Serverprotokoll.
  r.post('/setup', async (req, res) => {
    if (!(await perAddress.take(`setup:${clientKey(req.ip)}`))) fail(429, 'too_many_attempts');
    const b = req.body || {};
    if ((await userCount()) > 0) fail(409, 'setup_done');
    if (!app.state.setupCode || !safeEqual(String(b.code || '').trim().toUpperCase(), app.state.setupCode)) fail(403, 'setup_code_invalid');
    const firstName = check.string(b.firstName, 'firstName', { max: 80 });
    const lastName = check.string(b.lastName, 'lastName', { max: 80 });
    const email = check.email(b.email);
    const hash = await hashPassword(checkPassword(b.password));
    const user = await db.tx(async q => {
      await q.query('LOCK TABLE users IN EXCLUSIVE MODE');
      if ((await userCount(q)) > 0) fail(409, 'setup_done');
      const created = await q.one(
        'INSERT INTO users (email, first_name, last_name, password_hash, is_admin, ical_token) VALUES ($1, $2, $3, $4, true, $5) RETURNING id, first_name, last_name',
        [email, firstName, lastName, hash, randomToken(24)]
      );
      await audit(q, created, 'user.create', { subject: created, details: { setup: true, admin: true } });
      return created;
    });
    app.state.setupCode = null;
    await createSession(app, res, user.id);
    res.status(201).json({ ok: true });
  });

  r.post('/auth/login', async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const from = clientKey(req.ip);
    if (!(await perAddress.take(`login:${from}`)) || !(await perAccount.take(`login:${from}:${email}`)) || !(await perAccountAny.take(`login:${email}`))) {
      fail(429, 'too_many_attempts');
    }
    const user = email ? await db.one('SELECT id, password_hash, is_admin, active FROM users WHERE lower(email) = $1', [email]) : null;
    // Auch ohne passendes Konto rechnen, damit die Antwortzeit nichts verrät
    dummyHash = dummyHash || (await hashPassword(randomToken(16)));
    const ok = await verifyPassword(password, user?.password_hash || dummyHash);
    if (!user || !user.password_hash || !ok || !user.active) fail(401, 'invalid_credentials');
    // Sind lokale Konten abgeschaltet, bleibt die Anmeldung nur für Haupt-Admins möglich (Notzugang).
    if (!(await settings.get()).auth.localEnabled && !user.is_admin) fail(403, 'local_login_disabled');
    await perAccount.reset(`login:${from}:${email}`);
    await perAccountAny.reset(`login:${email}`);
    await createSession(app, res, user.id);
    res.json({ ok: true });
  });

  r.post('/auth/logout', async (req, res) => {
    await destroySession(app, req, res);
    res.json({ ok: true });
  });

  // ---- Single Sign-on ----
  r.get('/auth/oidc/start', async (req, res) => {
    try {
      const returnTo = safeReturnTo(req.query.returnTo);
      // Die Anmeldung muss auf der Adresse beginnen, auf die der Anmeldedienst zurückleitet (dort liegt das Vorgangs-Cookie).
      const origin = await oidc.base();
      if (req.query.via !== '1' && req.host !== new URL(origin).host) {
        return res.redirect(`${origin}/api/auth/oidc/start?via=1&returnTo=${encodeURIComponent(returnTo)}`);
      }
      res.redirect(await oidc.start(res, returnTo));
    } catch (err) {
      if (!(err instanceof HttpError)) console.error('Anmeldedienst nicht erreichbar:', err.message);
      res.redirect('/login?error=oidc_unavailable');
    }
  });

  r.get('/auth/oidc/callback', async (req, res) => {
    let result;
    try {
      result = await oidc.finish(req, res);
    } catch (err) {
      console.error('Anmeldung über den Anmeldedienst fehlgeschlagen:', err.code || '', err.message);
      return res.redirect('/login?error=oidc_failed');
    }
    const outcome = await db.tx(q => resolveOidcUser(q, result.claims));
    if (outcome.error) return res.redirect(`/login?error=${outcome.error}`);
    await createSession(app, res, outcome.userId);
    res.redirect(safeReturnTo(result.returnTo));
  });

  /** Ordnet die Anmeldung einem Benutzer zu: bekannte Kennung, sonst gleiche E-Mail-Adresse, sonst neues Konto. */
  async function resolveOidcUser(q, claims) {
    const sub = typeof claims.sub === 'string' ? claims.sub : '';
    if (!sub) return { error: 'oidc_failed' };
    let user = await q.one('SELECT id, active FROM users WHERE oidc_sub = $1', [sub]);
    if (!user) {
      const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : '';
      if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: 'oidc_no_email' };
      if (claims.email_verified === false) return { error: 'oidc_email_unverified' };
      const s = await settings.get();
      user = await q.one('SELECT id, active, oidc_sub FROM users WHERE lower(email) = $1 FOR UPDATE', [email]);
      if (user) {
        if (user.oidc_sub) return { error: 'oidc_conflict' };
        // Ein bestehendes Konto wird nur übernommen, wenn der Anmeldedienst die Adresse ausdrücklich bestätigt –
        // oder der Haupt-Admin festgelegt hat, dass dessen Adressen als bestätigt gelten. Sonst könnte sich jemand
        // beim Anmeldedienst eine fremde Adresse eintragen und so das Konto (auch das des Haupt-Admins) übernehmen.
        if (claims.email_verified !== true && !s.auth.oidc.trustEmail) return { error: 'oidc_email_unverified' };
        await q.query('UPDATE users SET oidc_sub = $1 WHERE id = $2', [sub, user.id]);
      } else {
        if (!s.auth.oidc.autoCreate) return { error: 'not_registered' };
        const name = typeof claims.name === 'string' ? claims.name.trim() : '';
        const first = (typeof claims.given_name === 'string' && claims.given_name.trim()) || name.split(/\s+/)[0] || email.split('@')[0];
        const last = (typeof claims.family_name === 'string' && claims.family_name.trim()) || name.split(/\s+/).slice(1).join(' ');
        const location = s.defaults.locationId ? await q.one('SELECT id FROM locations WHERE id = $1', [s.defaults.locationId]) : null;
        user = await q.one(
          'INSERT INTO users (email, first_name, last_name, oidc_sub, location_id, ical_token) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, active, first_name, last_name',
          [email, first.slice(0, 80), last.slice(0, 80), sub, location ? location.id : null, randomToken(24)]
        );
        await audit(q, user, 'user.create', { subject: user, details: { sso: true } });
      }
    }
    if (!user.active) return { error: 'inactive' };
    return { userId: user.id };
  }

  // ---- Passwort-Links ----
  const findToken = token =>
    db.one(
      `SELECT t.id, t.kind, t.user_id, u.email, u.first_name FROM password_tokens t JOIN users u ON u.id = t.user_id
       WHERE t.id = $1 AND t.used_at IS NULL AND t.expires_at > now() AND u.active`,
      [sha256(String(token))]
    );

  r.post('/auth/password/forgot', async (req, res) => {
    if (!(await perAddress.take(`forgot:${clientKey(req.ip)}`))) fail(429, 'too_many_attempts');
    const email = String(req.body?.email || '').trim().toLowerCase();
    // Je Adresse nur wenige Links in kurzer Zeit; die Antwort bleibt dieselbe
    if (email && (await perResetAddress.take(`forgot:${email}`)) && (await mailer.enabled())) {
      const s = await settings.get();
      const user = await db.one('SELECT id, email, first_name, locale, is_admin FROM users WHERE lower(email) = $1 AND active', [email]);
      if (user && (s.auth.localEnabled || user.is_admin)) {
        const { url } = await issuePasswordLink(app, user.id, 'reset');
        const p = { app: s.appearance.appName, url };
        await mailer.enqueue({
          to: user.email,
          subject: tr(user.locale, 'mail.reset.subject', p),
          body: `${tr(user.locale, 'mail.greeting', { name: user.first_name })}\n\n${tr(user.locale, 'mail.reset.body', p)}\n\n-- \n${p.app}`
        });
        mailer.flush();
      }
    }
    // Immer dieselbe Antwort, damit sich nicht ablesen lässt, welche Adressen ein Konto haben
    res.json({ ok: true });
  });

  r.get('/auth/password/token/:token', async (req, res) => {
    if (!(await perAddress.take(`token:${clientKey(req.ip)}`))) fail(429, 'too_many_attempts');
    const row = await findToken(req.params.token);
    if (!row) fail(404, 'token_invalid');
    res.json({ kind: row.kind, email: row.email, firstName: row.first_name });
  });

  r.post('/auth/password/set', async (req, res) => {
    if (!(await perAddress.take(`token:${clientKey(req.ip)}`))) fail(429, 'too_many_attempts');
    const row = await findToken(req.body?.token);
    if (!row) fail(404, 'token_invalid');
    const hash = await hashPassword(checkPassword(req.body?.password));
    await db.tx(async q => {
      await q.query('UPDATE users SET password_hash = $1 WHERE id = $2', [hash, row.user_id]);
      await q.query('DELETE FROM password_tokens WHERE user_id = $1', [row.user_id]);
      await q.query('DELETE FROM sessions WHERE user_id = $1', [row.user_id]);
    });
    await createSession(app, res, row.user_id);
    res.json({ ok: true });
  });

  // Eigenes Passwort ändern (nur Konten mit Passwort)
  r.post('/me/password', requireAuth, async (req, res) => {
    if (!(await perAccount.take(`pw:${req.user.id}`))) fail(429, 'too_many_attempts');
    const row = await db.one('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
    if (!row.password_hash) fail(400, 'no_local_password');
    if (!(await verifyPassword(String(req.body?.current || ''), row.password_hash))) fail(403, 'invalid_credentials');
    const hash = await hashPassword(checkPassword(req.body?.password));
    await db.query('UPDATE users SET password_hash = $1 WHERE id = $2', [hash, req.user.id]);
    // Andere Geräte abmelden; die aktuelle Sitzung bleibt bestehen
    await db.query('DELETE FROM sessions WHERE user_id = $1 AND id <> $2', [req.user.id, req.sessionId]);
    res.json({ ok: true });
  });

  return r;
}

/** Einladungs-E-Mail mit dem Link zum Festlegen des Passworts. */
export async function sendInviteMail({ settings, mailer }, user, link) {
  const s = await settings.get();
  const p = { app: s.appearance.appName, url: link.url, until: formatDate(user.locale, new Date(link.expiresAt).toISOString().slice(0, 10)) };
  const queued = await mailer.enqueue({
    to: user.email,
    subject: tr(user.locale, 'mail.invite.subject', p),
    body: `${tr(user.locale, 'mail.greeting', { name: user.first_name })}\n\n${tr(user.locale, 'mail.invite.body', p)}\n\n-- \n${p.app}`
  });
  if (queued) mailer.flush();
  return queued;
}
