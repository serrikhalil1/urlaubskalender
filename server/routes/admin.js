// Verwaltung durch den Haupt-Admin: Benutzer, Abteilungen, Standorte, Einstellungen, Protokoll.
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { isISODate, yearOf } from '../dates.js';
import { HttpError, check, fail } from '../http.js';
import { LOCATION_OPTIONS, STATES, holidaysFor, normalizeOptions } from '../holidays.js';
import { tr } from '../i18n.js';
import { createBackup, restoreBackup } from '../backup.js';
import { ROOT } from '../config.js';
import { audit, loadEntitlements } from '../repo.js';
import { MIN_PASSWORD_LENGTH, randomToken } from '../security.js';
import { requireAdmin } from '../sessions.js';
import { issuePasswordLink, sendInviteMail } from './auth.js';
import { logShape } from './departments.js';

const APP_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'];
const LOGO_MAX_BYTES = 512 * 1024;

export function adminRoutes(app) {
  const { db, config, settings, mailer, oidc } = app;
  const r = express.Router();
  r.use(requireAdmin);

  // ================= Benutzer =================
  const USER_LIST = `SELECT u.id, u.email, u.first_name, u.last_name, u.is_admin, u.active, u.department_id, u.location_id,
      u.password_hash IS NOT NULL AS has_password, u.oidc_sub IS NOT NULL AS has_sso, u.last_login_at,
      (SELECT COALESCE(json_agg(dl.department_id), '[]'::json) FROM department_leads dl WHERE dl.user_id = u.id) AS led,
      EXISTS (SELECT 1 FROM password_tokens t WHERE t.user_id = u.id AND t.used_at IS NULL AND t.expires_at > now()) AS invited
    FROM users u`;
  const userShape = u => ({
    id: u.id,
    email: u.email,
    firstName: u.first_name,
    lastName: u.last_name,
    isAdmin: u.is_admin,
    active: u.active,
    departmentId: u.department_id,
    locationId: u.location_id,
    hasPassword: u.has_password,
    hasSso: u.has_sso,
    invited: u.invited,
    led: u.led,
    lastLoginAt: u.last_login_at
  });

  r.get('/users', async (req, res) => {
    const year = yearOf(req.today);
    const [rows, s] = await Promise.all([db.many(`${USER_LIST} ORDER BY lower(u.last_name), lower(u.first_name), u.id`), settings.get()]);
    const ent = await loadEntitlements(db, rows.map(u => u.id), year, s.defaults.annualDays);
    res.json({ year, users: rows.map(u => ({ ...userShape(u), annualDays: ent.get(u.id).days })) });
  });

  async function parseUser(b, base = {}) {
    const out = { ...base };
    if ('firstName' in b) out.first_name = check.string(b.firstName, 'firstName', { max: 80 });
    if ('lastName' in b) out.last_name = check.string(b.lastName, 'lastName', { max: 80 });
    if ('email' in b) out.email = check.email(b.email);
    if ('departmentId' in b) out.department_id = check.optionalId(b.departmentId, 'departmentId');
    if ('locationId' in b) out.location_id = check.optionalId(b.locationId, 'locationId');
    if ('isAdmin' in b) out.is_admin = check.bool(b.isAdmin, 'isAdmin');
    if ('active' in b) out.active = check.bool(b.active, 'active');
    for (const f of ['first_name', 'last_name', 'email']) if (!out[f]) fail(400, 'invalid_input', { field: f });
    if (out.department_id != null && !(await db.one('SELECT 1 AS ok FROM departments WHERE id = $1', [out.department_id]))) fail(400, 'invalid_input', { field: 'departmentId' });
    if (out.location_id != null && !(await db.one('SELECT 1 AS ok FROM locations WHERE id = $1', [out.location_id]))) fail(400, 'invalid_input', { field: 'locationId' });
    return out;
  }

  const uniqueEmail = err => {
    if (err.code === '23505' && String(err.constraint).includes('email')) fail(409, 'email_taken');
    throw err;
  };

  async function setAnnualDays(q, userId, year, annualDays) {
    await q.query(
      `INSERT INTO entitlements (user_id, year, days) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, year) DO UPDATE SET days = EXCLUDED.days`,
      [userId, year, annualDays]
    );
  }

  r.post('/users', async (req, res) => {
    const b = req.body || {};
    const p = await parseUser(b, { is_admin: false, active: true, department_id: null, location_id: null });
    const s = await settings.get();
    const annualDays = b.annualDays != null ? check.days(b.annualDays, 'annualDays') : null;
    const user = await db
      .tx(async q => {
        const created = await q.one(
          `INSERT INTO users (email, first_name, last_name, is_admin, active, department_id, location_id, ical_token)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, first_name, last_name, department_id`,
          [p.email, p.first_name, p.last_name, p.is_admin, p.active, p.department_id, p.location_id, randomToken(24)]
        );
        if (annualDays != null && annualDays !== s.defaults.annualDays) await setAnnualDays(q, created.id, yearOf(req.today), annualDays);
        await audit(q, req.user, 'user.create', { subject: created, departmentId: created.department_id, details: { email: p.email, admin: p.is_admin } });
        return created;
      })
      .catch(uniqueEmail);
    res.status(201).json({ id: user.id });
  });

  /** Es muss immer mindestens ein aktiver Haupt-Admin übrig bleiben. */
  async function assertAdminRemains(q, exceptUserId) {
    const row = await q.one('SELECT count(*)::int AS n FROM users WHERE is_admin AND active AND id <> $1', [exceptUserId]);
    if (row.n === 0) fail(409, 'last_admin');
  }

  r.patch('/users/:id', async (req, res) => {
    const id = check.id(req.params.id, 'id');
    const b = req.body || {};
    const existing = await db.one('SELECT id, email, first_name, last_name, is_admin, active, department_id, location_id FROM users WHERE id = $1', [id]);
    if (!existing) fail(404, 'user_not_found');
    const p = await parseUser(b, existing);
    const annualDays = b.annualDays != null ? check.days(b.annualDays, 'annualDays') : null;
    const s = await settings.get();
    await db
      .tx(async q => {
        if (existing.is_admin && existing.active && (!p.is_admin || !p.active)) await assertAdminRemains(q, id);
        await q.query('UPDATE users SET email = $2, first_name = $3, last_name = $4, is_admin = $5, active = $6, department_id = $7, location_id = $8 WHERE id = $1', [id, p.email, p.first_name, p.last_name, p.is_admin, p.active, p.department_id, p.location_id]);
        if (!p.active) await q.query('DELETE FROM sessions WHERE user_id = $1', [id]);
        if (annualDays != null) {
          const year = yearOf(req.today);
          const current = (await loadEntitlements(q, [id], year, s.defaults.annualDays)).get(id);
          if (current.days !== annualDays) await setAnnualDays(q, id, year, annualDays);
        }
        const changed = Object.keys(p).filter(k => existing[k] !== p[k]);
        await audit(q, req.user, 'user.update', { subject: p, departmentId: p.department_id, details: { changed } });
      })
      .catch(uniqueEmail);
    res.json({ ok: true });
  });

  r.delete('/users/:id', async (req, res) => {
    const id = check.id(req.params.id, 'id');
    if (id === req.user.id) fail(409, 'cannot_delete_self');
    const existing = await db.one('SELECT id, first_name, last_name, is_admin, active, department_id FROM users WHERE id = $1', [id]);
    if (!existing) fail(404, 'user_not_found');
    await db.tx(async q => {
      if (existing.is_admin && existing.active) await assertAdminRemains(q, id);
      await q.query('DELETE FROM users WHERE id = $1', [id]);
      await audit(q, req.user, 'user.delete', { departmentId: existing.department_id, details: { name: `${existing.first_name} ${existing.last_name}` } });
    });
    res.json({ ok: true });
  });

  // Einladungslink zum Festlegen des Passworts (wird zusätzlich per E-Mail verschickt, wenn der Versand eingerichtet ist)
  r.post('/users/:id/invite', async (req, res) => {
    const id = check.id(req.params.id, 'id');
    const user = await db.one('SELECT id, email, first_name, last_name, locale, active, department_id FROM users WHERE id = $1', [id]);
    if (!user) fail(404, 'user_not_found');
    if (!user.active) fail(409, 'user_inactive');
    const link = await issuePasswordLink(app, id, 'invite');
    const mailed = await sendInviteMail(app, user, link);
    await audit(db, req.user, 'user.invite', { subject: user, departmentId: user.department_id, details: { mailed } });
    res.json({ url: link.url, expiresAt: link.expiresAt, mailed });
  });

  // ================= Abteilungen =================
  r.get('/departments', async (req, res) => {
    const rows = await db.many(
      `SELECT d.id, d.name, d.min_staff, d.group_id,
         (SELECT count(*)::int FROM users u WHERE u.department_id = d.id AND u.active) AS members,
         (SELECT COALESCE(json_agg(dl.user_id), '[]'::json) FROM department_leads dl WHERE dl.department_id = d.id) AS leads
       FROM departments d ORDER BY lower(d.name)`
    );
    res.json({ departments: rows.map(d => ({ id: d.id, name: d.name, minStaff: d.min_staff, groupId: d.group_id, members: d.members, leads: d.leads })) });
  });

  async function parseDepartment(b, base = {}) {
    const out = { ...base };
    if ('name' in b) out.name = check.string(b.name, 'name', { max: 80 });
    if ('minStaff' in b) out.min_staff = check.int(b.minStaff, 'minStaff', { min: 0, max: 10000 });
    if ('leads' in b) {
      if (!Array.isArray(b.leads) || b.leads.length > 50) fail(400, 'invalid_input', { field: 'leads' });
      out.leads = [...new Set(b.leads.map(x => check.id(x, 'leads')))];
      if (out.leads.length) {
        const found = await db.many('SELECT id FROM users WHERE id = ANY($1::bigint[])', [out.leads]);
        if (found.length !== out.leads.length) fail(400, 'invalid_input', { field: 'leads' });
      }
    }
    if (!out.name) fail(400, 'invalid_input', { field: 'name' });
    return out;
  }

  const uniqueName = err => {
    if (err.code === '23505') fail(409, 'name_taken');
    throw err;
  };

  async function saveLeads(q, departmentId, leads) {
    await q.query('DELETE FROM department_leads WHERE department_id = $1', [departmentId]);
    for (const userId of leads) await q.query('INSERT INTO department_leads (department_id, user_id) VALUES ($1, $2)', [departmentId, userId]);
  }

  r.post('/departments', async (req, res) => {
    const p = await parseDepartment(req.body || {}, { min_staff: 0, leads: [] });
    const row = await db
      .tx(async q => {
        const created = await q.one('INSERT INTO departments (name, min_staff) VALUES ($1, $2) RETURNING id', [p.name, p.min_staff]);
        await saveLeads(q, created.id, p.leads);
        await audit(q, req.user, 'department.create', { departmentId: created.id, details: { name: p.name } });
        return created;
      })
      .catch(uniqueName);
    res.status(201).json({ id: row.id });
  });

  r.patch('/departments/:id', async (req, res) => {
    const id = check.id(req.params.id, 'id');
    const existing = await db.one('SELECT id, name, min_staff FROM departments WHERE id = $1', [id]);
    if (!existing) fail(404, 'not_found');
    const p = await parseDepartment(req.body || {}, existing);
    await db
      .tx(async q => {
        await q.query('UPDATE departments SET name = $2, min_staff = $3 WHERE id = $1', [id, p.name, p.min_staff]);
        if (p.leads) await saveLeads(q, id, p.leads);
        await audit(q, req.user, 'department.update', { departmentId: id, details: { name: p.name } });
      })
      .catch(uniqueName);
    res.json({ ok: true });
  });

  r.delete('/departments/:id', async (req, res) => {
    const id = check.id(req.params.id, 'id');
    const existing = await db.one('SELECT id, name FROM departments WHERE id = $1', [id]);
    if (!existing) fail(404, 'not_found');
    await db.tx(async q => {
      await q.query('DELETE FROM departments WHERE id = $1', [id]);
      await audit(q, req.user, 'department.delete', { details: { name: existing.name } });
    });
    res.json({ ok: true });
  });

  // ================= Gruppen von Abteilungen =================
  r.get('/groups', async (req, res) => {
    const rows = await db.many(
      `SELECT g.id, g.name, (SELECT COALESCE(json_agg(d.id ORDER BY lower(d.name)), '[]'::json) FROM departments d WHERE d.group_id = g.id) AS departments
       FROM department_groups g ORDER BY lower(g.name)`
    );
    res.json({ groups: rows });
  });

  async function parseGroup(b, base = {}) {
    const out = { ...base };
    if ('name' in b) out.name = check.string(b.name, 'name', { max: 80 });
    if ('departments' in b) {
      if (!Array.isArray(b.departments) || b.departments.length > 500) fail(400, 'invalid_input', { field: 'departments' });
      out.departments = [...new Set(b.departments.map(x => check.id(x, 'departments')))];
      if (out.departments.length) {
        const found = await db.many('SELECT id FROM departments WHERE id = ANY($1::bigint[])', [out.departments]);
        if (found.length !== out.departments.length) fail(400, 'invalid_input', { field: 'departments' });
      }
    }
    if (!out.name) fail(400, 'invalid_input', { field: 'name' });
    return out;
  }

  /** Eine Abteilung gehört zu höchstens einer Gruppe: Die genannten wechseln in diese Gruppe, alle übrigen verlassen sie. */
  async function saveGroupDepartments(q, groupId, departmentIds) {
    await q.query('UPDATE departments SET group_id = NULL WHERE group_id = $1 AND NOT (id = ANY($2::bigint[]))', [groupId, departmentIds]);
    await q.query('UPDATE departments SET group_id = $1 WHERE id = ANY($2::bigint[])', [groupId, departmentIds]);
  }

  r.post('/groups', async (req, res) => {
    const p = await parseGroup(req.body || {}, { departments: [] });
    const row = await db
      .tx(async q => {
        const created = await q.one('INSERT INTO department_groups (name) VALUES ($1) RETURNING id', [p.name]);
        await saveGroupDepartments(q, created.id, p.departments);
        await audit(q, req.user, 'group.create', { details: { name: p.name } });
        return created;
      })
      .catch(uniqueName);
    res.status(201).json({ id: row.id });
  });

  r.patch('/groups/:id', async (req, res) => {
    const id = check.id(req.params.id, 'id');
    const existing = await db.one('SELECT id, name FROM department_groups WHERE id = $1', [id]);
    if (!existing) fail(404, 'not_found');
    const p = await parseGroup(req.body || {}, existing);
    await db
      .tx(async q => {
        await q.query('UPDATE department_groups SET name = $2 WHERE id = $1', [id, p.name]);
        if (p.departments) await saveGroupDepartments(q, id, p.departments);
        await audit(q, req.user, 'group.update', { details: { name: p.name } });
      })
      .catch(uniqueName);
    res.json({ ok: true });
  });

  r.delete('/groups/:id', async (req, res) => {
    const id = check.id(req.params.id, 'id');
    const existing = await db.one('SELECT id, name FROM department_groups WHERE id = $1', [id]);
    if (!existing) fail(404, 'not_found');
    await db.tx(async q => {
      await q.query('DELETE FROM department_groups WHERE id = $1', [id]);
      await audit(q, req.user, 'group.delete', { details: { name: existing.name } });
    });
    res.json({ ok: true });
  });

  // ================= Standorte und Feiertage =================
  r.get('/locations', async (req, res) => {
    const year = yearOf(req.today);
    const rows = await db.many(
      `SELECT l.id, l.name, l.state, l.options, (SELECT count(*)::int FROM users u WHERE u.location_id = l.id AND u.active) AS members
       FROM locations l ORDER BY lower(l.name)`
    );
    res.json({
      year,
      states: STATES,
      options: LOCATION_OPTIONS,
      locations: rows.map(l => ({ id: l.id, name: l.name, state: l.state, options: normalizeOptions(l.state, l.options), members: l.members, holidays: Object.keys(holidaysFor(year, l.state, l.options)).length }))
    });
  });

  // Feiertagsliste für ein Bundesland (Vorschau im Standort-Dialog)
  r.get('/holidays', async (req, res) => {
    const state = check.oneOf(req.query.state, 'state', Object.keys(STATES));
    const year = check.int(req.query.year ?? yearOf(req.today), 'year', { min: 2000, max: 2100 });
    const options = {};
    for (const key of Object.keys(LOCATION_OPTIONS)) if (req.query[key] != null) options[key] = req.query[key] === 'true';
    const list = Object.entries(holidaysFor(year, state, options))
      .map(([date, key]) => ({ date, key }))
      .sort((a, b) => (a.date < b.date ? -1 : 1));
    res.json({ year, state, holidays: list });
  });

  function parseLocation(b, base = {}) {
    const out = { ...base };
    if ('name' in b) out.name = check.string(b.name, 'name', { max: 80 });
    if ('state' in b) out.state = check.oneOf(b.state, 'state', Object.keys(STATES));
    if (!out.name || !out.state) fail(400, 'invalid_input', { field: 'name' });
    out.options = normalizeOptions(out.state, 'options' in b ? b.options : out.options);
    return out;
  }

  r.post('/locations', async (req, res) => {
    const p = parseLocation(req.body || {});
    const row = await db
      .tx(async q => {
        const created = await q.one('INSERT INTO locations (name, state, options) VALUES ($1, $2, $3) RETURNING id', [p.name, p.state, JSON.stringify(p.options)]);
        await audit(q, req.user, 'location.create', { details: { name: p.name, state: p.state } });
        return created;
      })
      .catch(uniqueName);
    res.status(201).json({ id: row.id });
  });

  r.patch('/locations/:id', async (req, res) => {
    const id = check.id(req.params.id, 'id');
    const existing = await db.one('SELECT id, name, state, options FROM locations WHERE id = $1', [id]);
    if (!existing) fail(404, 'not_found');
    const p = parseLocation(req.body || {}, existing);
    await db
      .tx(async q => {
        await q.query('UPDATE locations SET name = $2, state = $3, options = $4 WHERE id = $1', [id, p.name, p.state, JSON.stringify(p.options)]);
        await audit(q, req.user, 'location.update', { details: { name: p.name, state: p.state } });
      })
      .catch(uniqueName);
    res.json({ ok: true });
  });

  r.delete('/locations/:id', async (req, res) => {
    const id = check.id(req.params.id, 'id');
    const existing = await db.one('SELECT id, name, (SELECT count(*)::int FROM users u WHERE u.location_id = locations.id) AS members FROM locations WHERE id = $1', [id]);
    if (!existing) fail(404, 'not_found');
    if (existing.members > 0) fail(409, 'location_in_use', { members: existing.members });
    await db.tx(async q => {
      await q.query('DELETE FROM locations WHERE id = $1', [id]);
      await audit(q, req.user, 'location.delete', { details: { name: existing.name } });
    });
    const s = await settings.get();
    if (s.defaults.locationId === id) await settings.save('defaults', { ...s.defaults, locationId: null });
    res.json({ ok: true });
  });

  // ================= Einstellungen =================
  async function settingsView() {
    const s = await settings.get();
    const logo = await db.one("SELECT extract(epoch FROM updated_at)::bigint AS version FROM assets WHERE key = 'logo'");
    return {
      appearance: { appName: s.appearance.appName, accent: s.appearance.accent, logoVersion: logo ? logo.version : null },
      auth: {
        localEnabled: s.auth.localEnabled,
        baseUrl: config.baseUrl,
        externalUrl: s.auth.externalUrl,
        oidc: {
          enabled: s.auth.oidc.enabled,
          issuer: s.auth.oidc.issuer,
          clientId: s.auth.oidc.clientId,
          hasSecret: Boolean(s.auth.oidc.clientSecret),
          buttonLabel: s.auth.oidc.buttonLabel,
          autoCreate: s.auth.oidc.autoCreate,
          trustEmail: Boolean(s.auth.oidc.trustEmail),
          redirectBase: s.auth.oidc.redirectBase === 'external' && s.auth.externalUrl ? 'external' : 'local',
          redirectUri: oidc.redirectUri(await oidc.base())
        }
      },
      mail: { enabled: s.mail.enabled, host: s.mail.host, port: s.mail.port, security: s.mail.security, user: s.mail.user, hasPassword: Boolean(s.mail.password), from: s.mail.from },
      defaults: s.defaults,
      rules: s.rules
    };
  }

  r.get('/settings', async (req, res) => res.json(await settingsView()));

  /** Zugangsdaten: nicht mitgesendet = unverändert, null oder '' = löschen, Text = neu setzen. */
  const secret = (value, current) => (value === undefined ? current : value === null || value === '' ? null : settings.encrypt(check.string(value, 'secret', { max: 500 })));

  /** Externe Adresse: nur Schema, Host und Port (kein Pfad); leer = keine. */
  function externalUrl(value) {
    const raw = check.optionalString(value, 'externalUrl', { max: 300 });
    if (!raw) return '';
    let url;
    try {
      url = new URL(raw);
    } catch {
      fail(400, 'external_url_invalid');
    }
    if (!['http:', 'https:'].includes(url.protocol) || url.pathname.replace(/\/+$/, '') || url.search || url.hash || url.username) fail(400, 'external_url_invalid');
    return url.origin === config.baseUrl ? '' : url.origin;
  }

  r.patch('/settings', async (req, res) => {
    const b = req.body || {};
    for (const key of ['appearance', 'auth', 'mail', 'defaults', 'rules']) {
      if (key in b && (typeof b[key] !== 'object' || b[key] === null || Array.isArray(b[key]))) fail(400, 'invalid_input', { field: key });
    }
    if (b.auth && 'oidc' in b.auth && (typeof b.auth.oidc !== 'object' || b.auth.oidc === null || Array.isArray(b.auth.oidc))) fail(400, 'invalid_input', { field: 'oidc' });
    const s = await settings.get();
    const changed = [];

    if (b.appearance) {
      const a = { ...s.appearance };
      if ('appName' in b.appearance) a.appName = check.string(b.appearance.appName, 'appName', { max: 60 });
      if ('accent' in b.appearance) a.accent = check.color(b.appearance.accent, 'accent');
      await settings.save('appearance', a);
      changed.push('appearance');
    }

    if (b.auth) {
      const a = { localEnabled: s.auth.localEnabled, externalUrl: s.auth.externalUrl, oidc: { ...s.auth.oidc } };
      if ('externalUrl' in b.auth) a.externalUrl = externalUrl(b.auth.externalUrl);
      if ('localEnabled' in b.auth) a.localEnabled = check.bool(b.auth.localEnabled, 'localEnabled');
      const o = b.auth.oidc;
      if (o) {
        if ('enabled' in o) a.oidc.enabled = check.bool(o.enabled, 'enabled');
        if ('issuer' in o) a.oidc.issuer = check.optionalString(o.issuer, 'issuer', { max: 300 });
        if ('clientId' in o) a.oidc.clientId = check.optionalString(o.clientId, 'clientId', { max: 200 });
        if ('buttonLabel' in o) a.oidc.buttonLabel = check.optionalString(o.buttonLabel, 'buttonLabel', { max: 60 });
        if ('autoCreate' in o) a.oidc.autoCreate = check.bool(o.autoCreate, 'autoCreate');
        if ('trustEmail' in o) a.oidc.trustEmail = check.bool(o.trustEmail, 'trustEmail');
        if ('redirectBase' in o) a.oidc.redirectBase = check.oneOf(o.redirectBase, 'redirectBase', ['local', 'external']);
        a.oidc.clientSecret = secret(o.clientSecret, a.oidc.clientSecret);
        if (a.oidc.enabled && (!a.oidc.issuer || !a.oidc.clientId)) fail(400, 'oidc_incomplete');
      }
      if (a.oidc.redirectBase === 'external' && !a.externalUrl) a.oidc.redirectBase = 'local';
      // Ohne Single Sign-on müssen lokale Konten möglich bleiben, sonst sperrt sich die Firma aus.
      if (!a.localEnabled && !a.oidc.enabled) fail(400, 'no_login_method');
      await settings.save('auth', a);
      oidc.invalidate();
      changed.push('auth');
    }

    if (b.mail) {
      const m = { ...s.mail };
      if ('enabled' in b.mail) m.enabled = check.bool(b.mail.enabled, 'enabled');
      if ('host' in b.mail) m.host = check.optionalString(b.mail.host, 'host', { max: 200 });
      if ('port' in b.mail) m.port = check.int(b.mail.port, 'port', { min: 1, max: 65535 });
      if ('security' in b.mail) m.security = check.oneOf(b.mail.security, 'security', ['starttls', 'tls', 'none']);
      if ('user' in b.mail) m.user = check.optionalString(b.mail.user, 'user', { max: 200 });
      if ('from' in b.mail) m.from = b.mail.from ? check.email(b.mail.from, 'from') : '';
      m.password = secret(b.mail.password, m.password);
      if (m.enabled && (!m.host || !m.from)) fail(400, 'mail_incomplete');
      await settings.save('mail', m);
      changed.push('mail');
    }

    if (b.defaults) {
      const d = { ...s.defaults };
      if ('annualDays' in b.defaults) d.annualDays = check.days(b.defaults.annualDays, 'annualDays', { min: 0, max: 366 });
      if ('locationId' in b.defaults) {
        d.locationId = check.optionalId(b.defaults.locationId, 'locationId');
        if (d.locationId != null && !(await db.one('SELECT 1 AS ok FROM locations WHERE id = $1', [d.locationId]))) fail(400, 'invalid_input', { field: 'locationId' });
      }
      if ('selfEntitlement' in b.defaults) d.selfEntitlement = check.bool(b.defaults.selfEntitlement, 'selfEntitlement');
      if ('sickMark' in b.defaults) {
        d.sickMark = check.bool(b.defaults.sickMark, 'sickMark');
        // Beim Abschalten verschwinden die vorhandenen Markierungen, damit keine Gesundheitsdaten zurückbleiben
        if (!d.sickMark && s.defaults.sickMark) await db.query("UPDATE absences SET marked_sick = false, own_note = '' WHERE marked_sick OR own_note <> ''");
      }
      await settings.save('defaults', d);
      changed.push('defaults');
    }

    if (b.rules) {
      const rules = { approval: s.rules.approval, carryover: { ...s.rules.carryover } };
      if ('approval' in b.rules) rules.approval = check.bool(b.rules.approval, 'approval');
      const c = b.rules.carryover;
      if (c !== undefined) {
        if (typeof c !== 'object' || c === null || Array.isArray(c)) fail(400, 'invalid_input', { field: 'carryover' });
        if ('enabled' in c) rules.carryover.enabled = check.bool(c.enabled, 'enabled');
        // Obergrenze: leer = unbegrenzt
        if ('maxDays' in c) rules.carryover.maxDays = c.maxDays == null || c.maxDays === '' ? null : check.days(c.maxDays, 'maxDays', { min: 0.5, max: 366 });
        // Verfallstag im Folgejahr als MM-DD (muss es in jedem Jahr geben, also nicht der 29.2.); leer = kein Verfall
        if ('expiry' in c) {
          if (c.expiry !== '' && !(typeof c.expiry === 'string' && /^\d{2}-\d{2}$/.test(c.expiry) && isISODate(`2001-${c.expiry}`))) fail(400, 'invalid_input', { field: 'expiry' });
          rules.carryover.expiry = c.expiry;
        }
        if ('firstYear' in c) rules.carryover.firstYear = c.firstYear == null || c.firstYear === '' ? null : check.int(c.firstYear, 'firstYear', { min: 2000, max: 2100 });
      }
      // Ohne Angabe beginnt der Übertrag mit dem Resturlaub des laufenden Jahres, nicht rückwirkend
      if (rules.carryover.enabled && rules.carryover.firstYear == null) rules.carryover.firstYear = yearOf(req.today);
      await db.tx(async q => {
        await settings.save('rules', rules, q);
        // Wird die Genehmigung abgeschaltet, gelten offene Anträge als eingetragen
        if (!rules.approval && s.rules.approval) await q.query("UPDATE absences SET status = 'approved' WHERE status = 'pending'");
      });
      settings.invalidate();
      changed.push('rules');
    }

    if (changed.length) await audit(db, req.user, 'settings.update', { details: { sections: changed } });
    res.json(await settingsView());
  });

  // Logo hochladen: Bilddatei direkt als Inhalt der Anfrage
  r.put('/settings/logo', express.raw({ type: LOGO_TYPES, limit: LOGO_MAX_BYTES }), async (req, res) => {
    const mime = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (!LOGO_TYPES.includes(mime) || !Buffer.isBuffer(req.body) || !req.body.length) fail(400, 'logo_invalid');
    await db.query(
      `INSERT INTO assets (key, mime, data, updated_at) VALUES ('logo', $1, $2, now())
       ON CONFLICT (key) DO UPDATE SET mime = EXCLUDED.mime, data = EXCLUDED.data, updated_at = now()`,
      [mime, req.body]
    );
    await audit(db, req.user, 'settings.update', { details: { sections: ['logo'] } });
    res.json(await settingsView());
  });

  r.delete('/settings/logo', async (req, res) => {
    await db.query("DELETE FROM assets WHERE key = 'logo'");
    await audit(db, req.user, 'settings.update', { details: { sections: ['logo'] } });
    res.json(await settingsView());
  });

  // Test-E-Mail mit den gespeicherten Zugangsdaten
  r.post('/settings/mail/test', async (req, res) => {
    const to = check.email(req.body?.to, 'to');
    const s = await settings.get();
    const p = { app: s.appearance.appName };
    try {
      await mailer.sendNow({ to, subject: tr(req.user.locale, 'mail.test.subject', p), body: tr(req.user.locale, 'mail.test.body', p) });
    } catch (err) {
      fail(502, 'mail_failed', { message: String(err.message).slice(0, 300) });
    }
    res.json({ ok: true });
  });

  // Erreichbarkeit des Anmeldedienstes mit den gespeicherten Zugangsdaten prüfen
  r.post('/settings/oidc/test', async (req, res) => {
    const s = await settings.get();
    if (!s.auth.oidc.issuer || !s.auth.oidc.clientId) fail(400, 'oidc_incomplete');
    try {
      const result = await oidc.test({ issuer: s.auth.oidc.issuer, clientId: s.auth.oidc.clientId, secret: await settings.oidcSecret() });
      res.json({ ok: true, issuer: result.issuer });
    } catch (err) {
      if (err instanceof HttpError) throw err;
      fail(502, 'oidc_unreachable', { message: String(err.message).slice(0, 300) });
    }
  });

  // ================= Protokoll (alles) =================
  // ================= Sicherung und Wiederherstellung =================
  const backupPassword = value => {
    if (typeof value !== 'string' || value.length < MIN_PASSWORD_LENGTH || value.length > 200) fail(400, 'backup_password_short', { min: MIN_PASSWORD_LENGTH });
    return value;
  };

  r.post('/backup', async (req, res) => {
    const password = backupPassword(req.body?.password);
    // Der Eintrag im Protokoll entsteht vor dem Abbild und ist damit selbst Teil der Sicherung
    await audit(db, req.user, 'backup.create', { details: {} });
    const out = await createBackup(app, password, { appVersion: APP_VERSION });
    // Dateiname mit der Ortszeit des Servers
    const d = new Date(out.created);
    const two = n => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}`;
    res.set({
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename="urlaubskalender-sicherung-${stamp}.ukb"`,
      'Content-Length': String(out.file.length),
      'X-Backup-Tables': String(out.tables),
      'X-Backup-Rows': String(out.rows)
    });
    res.send(out.file);
  });

  r.post('/restore', express.raw({ type: 'application/octet-stream', limit: '200mb' }), async (req, res) => {
    let password;
    try {
      password = decodeURIComponent(String(req.headers['x-backup-password'] || ''));
    } catch {
      password = '';
    }
    backupPassword(password);
    if (!Buffer.isBuffer(req.body) || !req.body.length) fail(400, 'backup_invalid');
    const out = await restoreBackup(app, req.body, password);
    // Die laufende Sitzung gehört zum alten Stand; nach der Wiederherstellung gelten die Sitzungen der Sicherung
    console.log(`Sicherung vom ${out.created} wiederhergestellt durch ${req.user.email}: ${out.tables} Tabellen, ${out.rows} Zeilen`);
    res.json({ ok: true, tables: out.tables, rows: out.rows, created: out.created, migrated: out.migrated });
  });

  r.get('/log', async (req, res) => {
    const limit = check.int(req.query.limit ?? 50, 'limit', { min: 1, max: 200 });
    const before = req.query.before != null ? check.id(req.query.before, 'before') : null;
    const rows = await db.many('SELECT id, at, actor_name, action, subject_name, details FROM audit_log WHERE ($1::bigint IS NULL OR id < $1) ORDER BY id DESC LIMIT $2', [before, limit]);
    res.json({ entries: rows.map(logShape) });
  });

  return r;
}
