// Ersteinrichtung, Anmeldung, Schutz der Schnittstelle, Einladungslinks und Single Sign-on (mit einem nachgebauten Anmeldedienst).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { after, before, describe, test } from 'node:test';
import { createLimiter } from '../server/security.js';
import { createTestEnv, seedCompany, shutdown } from './helpers.js';

after(shutdown);

describe('Ersteinrichtung', () => {
  let env;
  before(async () => {
    env = await createTestEnv();
  });

  test('ohne Benutzer verlangt die Anwendung die Einrichtung und nennt den Code nur im Serverprotokoll', async () => {
    const c = env.client();
    const pub = await c.get('/api/public');
    assert.equal(pub.data.setupRequired, true);
    assert.equal(JSON.stringify(pub.data).includes(env.setupCode), false);
    assert.equal(env.logs.join('\n').includes(env.setupCode), true);
    assert.equal((await c.get('/api/me')).status, 401);
  });

  test('falscher Code wird abgelehnt, zu kurzes Passwort auch', async () => {
    const c = env.client();
    const base = { firstName: 'Ada', lastName: 'Admin', email: 'ada@example.de', password: 'ein-langes-passwort' };
    assert.equal((await c.post('/api/setup', { ...base, code: 'AAAA-BBBB-CCCC' })).status, 403);
    const short = await c.post('/api/setup', { ...base, code: env.setupCode, password: 'kurz' });
    assert.equal(short.status, 400);
    assert.equal(short.data.error.code, 'password_too_short');
  });

  test('der erste Benutzer wird Haupt-Admin; danach ist die Einrichtung geschlossen', async () => {
    const c = env.client();
    const ok = await c.post('/api/setup', { code: env.setupCode.toLowerCase(), firstName: 'Ada', lastName: 'Admin', email: 'Ada@Example.de', password: 'ein-langes-passwort' });
    assert.equal(ok.status, 201);
    const me = await c.get('/api/me');
    assert.equal(me.data.user.isAdmin, true);
    assert.equal(me.data.user.email, 'ada@example.de');
    const again = await env.client().post('/api/setup', { code: env.setupCode, firstName: 'B', lastName: 'B', email: 'b@example.de', password: 'ein-langes-passwort' });
    assert.equal(again.status, 409);
    assert.equal((await c.get('/api/public')).data.setupRequired, false);
  });
});

describe('Anmeldung und Schutz der Schnittstelle', () => {
  let env;
  let c;
  let p;
  let password;
  before(async () => {
    env = await createTestEnv();
    ({ clients: c, people: p, password } = await seedCompany(env));
  });

  test('Anmeldung mit Passwort, Abmeldung beendet die Sitzung', async () => {
    const b = env.client();
    assert.equal((await b.post('/api/auth/login', { email: 'anna@example.de', password: 'falsch-falsch' })).status, 401);
    assert.equal((await b.post('/api/auth/login', { email: 'ANNA@example.de', password })).status, 200);
    assert.equal((await b.get('/api/me')).data.user.firstName, 'Anna');
    assert.equal((await b.post('/api/auth/logout')).status, 200);
    assert.equal((await b.get('/api/me')).status, 401);
  });

  test('das Sitzungs-Cookie ist für Skripte nicht lesbar', async () => {
    const res = await fetch(`${env.base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', origin: env.base }, body: JSON.stringify({ email: 'anna@example.de', password }) });
    const cookie = res.headers.getSetCookie().find(x => x.startsWith('uk_session='));
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Lax/i);
  });

  test('zu viele Fehlversuche werden gebremst', async () => {
    const b = env.client();
    let last;
    for (let i = 0; i < 11; i++) last = await b.post('/api/auth/login', { email: 'niemand@example.de', password: 'falsch-falsch' });
    assert.equal(last.status, 429);
  });

  test('die Zähler der Zugriffsbegrenzung überstehen einen Neustart', async () => {
    const options = { name: 'neustart-test', limit: 2, windowMs: 60000 };
    const first = createLimiter(env.db, options);
    assert.equal(await first.take('x'), true);
    assert.equal(await first.take('x'), true);
    assert.equal(await first.take('x'), false);
    // Eine neue Begrenzung mit derselben Datenbank, wie nach einem Neustart der Anwendung
    const restarted = createLimiter(env.db, options);
    assert.equal(await restarted.take('x'), false);
    assert.equal(await restarted.take('y'), true);
    await restarted.reset('x');
    assert.equal(await restarted.take('x'), true);
  });

  test('schreibende Anfragen von fremden Seiten oder als Formular werden abgelehnt', async () => {
    const foreign = await c.anna.post('/api/absences', { type: 'vacation', start: '2027-03-01', end: '2027-03-01' }, { headers: { origin: 'https://boese.example.com' } });
    assert.equal(foreign.status, 403);
    assert.equal(foreign.data.error.code, 'bad_origin');
    const form = await c.anna.request('POST', '/api/absences', 'type=vacation', { raw: true, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    assert.equal(form.status, 415);
  });

  test('Rechte: Mitarbeiter, Teamleitung, Haupt-Admin', async () => {
    assert.equal((await c.anna.get('/api/admin/users')).status, 403);
    assert.equal((await c.lead.get('/api/admin/settings')).status, 403);
    assert.equal((await c.anna.get('/api/departments/managed')).data.departments.length, 0);
    assert.equal((await c.lead.get('/api/departments/managed')).data.departments.length, 1);
    assert.equal((await c.admin.get('/api/departments/managed')).data.departments.length, 2);
    const sales = (await c.lead.get('/api/departments/managed')).data.departments[0].id;
    assert.equal((await c.anna.get(`/api/departments/${sales}/overview`)).status, 403);
    assert.equal((await c.carl.get(`/api/departments/${sales}/export.csv`)).status, 403);
    assert.equal((await c.anna.put(`/api/users/${p.anna}/entitlement`, { year: 2026, days: 99 })).status, 403);
    assert.equal((await c.anna.put(`/api/departments/${sales}/min-staff`, { minStaff: 0 })).status, 403);
  });

  test('Einladungslink gilt nur einmal; „Passwort vergessen“ verrät nicht, ob es ein Konto gibt', async () => {
    const invite = await c.admin.post(`/api/admin/users/${p.ben}/invite`);
    const token = invite.data.url.split('/').pop();
    const b = env.client();
    assert.equal((await b.get(`/api/auth/password/token/${token}`)).data.email, 'ben@example.de');
    assert.equal((await b.post('/api/auth/password/set', { token, password: 'neues-passwort-123' })).status, 200);
    assert.equal((await b.get('/api/me')).data.user.firstName, 'Ben');
    assert.equal((await env.client().post('/api/auth/password/set', { token, password: 'noch-ein-passwort-1' })).status, 404);
    // Die alte Sitzung von Ben ist nach dem Passwortwechsel ungültig
    assert.equal((await c.ben.get('/api/me')).status, 401);
    const known = await env.client().post('/api/auth/password/forgot', { email: 'anna@example.de' });
    const unknown = await env.client().post('/api/auth/password/forgot', { email: 'unbekannt@example.de' });
    assert.deepEqual(known.data, unknown.data);
  });

  test('lokale Konten lassen sich nur abschalten, wenn Single Sign-on eingerichtet ist', async () => {
    const r = await c.admin.patch('/api/admin/settings', { auth: { localEnabled: false } });
    assert.equal(r.status, 400);
    assert.equal(r.data.error.code, 'no_login_method');
  });

  test('deaktivierte Benutzer verlieren sofort den Zugang', async () => {
    assert.equal((await c.carl.get('/api/me')).status, 200);
    assert.equal((await c.admin.patch(`/api/admin/users/${p.carl}`, { active: false })).status, 200);
    assert.equal((await c.carl.get('/api/me')).status, 401);
    assert.equal((await env.client().post('/api/auth/login', { email: 'carl@example.de', password })).status, 401);
    const cal = await c.anna.get('/api/calendar?from=2026-12-01&to=2026-12-31');
    assert.equal(cal.data.people.some(x => x.id === p.carl), false);
  });
});

// ---------- Nachgebauter Anmeldedienst (OpenID Connect) ----------
function startFakeIdp() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-key', alg: 'RS256', use: 'sig' };
  const state = { issuer: '', user: null, codes: new Map(), clientId: 'urlaubskalender', clientSecret: 'idp-geheimnis' };
  const b64 = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const sign = claims => {
    const data = `${b64({ alg: 'RS256', typ: 'JWT', kid: 'test-key' })}.${b64(claims)}`;
    return `${data}.${crypto.sign('sha256', Buffer.from(data), privateKey).toString('base64url')}`;
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, state.issuer);
    const json = (code, body) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === '/.well-known/openid-configuration') {
      return json(200, {
        issuer: state.issuer,
        authorization_endpoint: `${state.issuer}/authorize`,
        token_endpoint: `${state.issuer}/token`,
        jwks_uri: `${state.issuer}/jwks`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic']
      });
    }
    if (url.pathname === '/jwks') return json(200, { keys: [jwk] });
    if (url.pathname === '/token' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => (body += chunk));
      req.on('end', () => {
        const form = new URLSearchParams(body);
        const grant = state.codes.get(form.get('code'));
        const challenge = crypto.createHash('sha256').update(form.get('code_verifier') || '').digest('base64url');
        if (!grant || form.get('client_id') !== state.clientId || form.get('client_secret') !== state.clientSecret || challenge !== grant.challenge) return json(400, { error: 'invalid_grant' });
        state.codes.delete(form.get('code'));
        const now = Math.floor(Date.now() / 1000);
        json(200, { access_token: 'zugriff', token_type: 'Bearer', expires_in: 300, id_token: sign({ iss: state.issuer, aud: state.clientId, iat: now, exp: now + 300, nonce: grant.nonce, ...grant.user }) });
      });
      return undefined;
    }
    return json(404, { error: 'not_found' });
  });
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      state.issuer = `http://127.0.0.1:${server.address().port}`;
      resolve({
        ...state,
        get issuer() {
          return state.issuer;
        },
        /** Spielt den Benutzer am Anmeldedienst: bestätigt die Anmeldung und liefert den Rücksprung zur Anwendung. */
        approve(authorizeUrl, user) {
          const u = new URL(authorizeUrl);
          const code = crypto.randomBytes(8).toString('hex');
          state.codes.set(code, { challenge: u.searchParams.get('code_challenge'), nonce: u.searchParams.get('nonce'), user });
          return `${u.searchParams.get('redirect_uri')}?code=${code}&state=${encodeURIComponent(u.searchParams.get('state'))}`;
        },
        close: () => new Promise(done => server.close(done))
      });
    });
  });
}

describe('Dauer einer Anmeldung', () => {
  test('spätestens nach 30 Tagen ist eine neue Anmeldung nötig, auch bei laufender Nutzung', async () => {
    const env = await createTestEnv();
    const { clients } = await seedCompany(env);
    assert.equal((await clients.anna.get('/api/me')).status, 200);
    // Sitzung wurde vor 29 Tagen angelegt und seither ständig genutzt: gilt noch
    await env.db.query("UPDATE sessions SET created_at = now() - interval '29 days', expires_at = now() + interval '14 days'");
    assert.equal((await clients.anna.get('/api/me')).status, 200);
    await env.db.query("UPDATE sessions SET created_at = now() - interval '31 days', expires_at = now() + interval '14 days'");
    assert.equal((await clients.anna.get('/api/me')).status, 401);
  });
});

describe('Single Sign-on (OpenID Connect)', () => {
  let env;
  let idp;
  let c;
  let p;
  before(async () => {
    env = await createTestEnv();
    ({ clients: c, people: p } = await seedCompany(env));
    idp = await startFakeIdp();
    const r = await c.admin.patch('/api/admin/settings', { auth: { oidc: { enabled: true, issuer: idp.issuer, clientId: idp.clientId, clientSecret: idp.clientSecret, buttonLabel: 'Firmen-Login', autoCreate: true } } });
    assert.equal(r.status, 200);
  });
  after(() => idp.close());

  /** Durchläuft die Anmeldung über den Anmeldedienst und liefert den Client samt Ziel der letzten Weiterleitung. */
  async function ssoLogin(user, { tamperState = false } = {}) {
    const browser = env.client();
    const start = await browser.get('/api/auth/oidc/start?returnTo=/mein-urlaub');
    assert.equal(start.status, 302);
    let back = idp.approve(start.headers.get('location'), user);
    if (tamperState) back = back.replace(/state=[^&]+/, 'state=gefaelscht');
    const done = await browser.get(back);
    assert.equal(done.status, 302);
    return { browser, location: done.headers.get('location') };
  }

  test('Zugangsdaten werden verschlüsselt gespeichert und nie zurückgegeben', async () => {
    const s = await c.admin.get('/api/admin/settings');
    assert.equal(s.data.auth.oidc.hasSecret, true);
    assert.equal(JSON.stringify(s.data).includes(idp.clientSecret), false);
    const stored = await env.db.one("SELECT value FROM settings WHERE key = 'auth'");
    assert.equal(JSON.stringify(stored.value).includes(idp.clientSecret), false);
    assert.equal((await c.admin.post('/api/admin/settings/oidc/test')).data.issuer, idp.issuer);
    const pub = await env.client().get('/api/public');
    assert.deepEqual(pub.data.auth, { local: true, oidc: true, oidcLabel: 'Firmen-Login' });
  });

  test('über die externe https-Adresse erhalten Cookies „Secure“ und die Antwort HSTS, lokal über http nicht', async () => {
    const http = await import('node:http');
    const login = host =>
      new Promise((resolve, reject) => {
        const u = new URL(env.base);
        const req = http.request({ host: u.hostname, port: u.port, path: '/api/auth/oidc/start', method: 'GET', headers: { host } }, res => {
          res.resume();
          res.on('end', () => resolve({ cookie: String(res.headers['set-cookie'] || ''), hsts: res.headers['strict-transport-security'] || null }));
        });
        req.on('error', reject);
        req.end();
      });
    assert.equal((await c.admin.patch('/api/admin/settings', { auth: { externalUrl: 'https://urlaub.example.test', oidc: { redirectBase: 'external' } } })).status, 200);
    const external = await login('urlaub.example.test');
    assert.match(external.cookie, /uk_oidc=.*; Secure/i);
    assert.equal(external.hsts, 'max-age=15552000');
    const local = await login(new URL(env.base).host);
    assert.doesNotMatch(local.cookie, /; Secure/i);
    assert.equal(local.hsts, null);
    assert.equal((await c.admin.patch('/api/admin/settings', { auth: { externalUrl: '' } })).status, 200);
  });

  test('Redirect-URI lässt sich zwischen lokaler und externer Adresse umschalten', async () => {
    const ext = 'https://urlaub.example.test';
    assert.equal((await c.admin.patch('/api/admin/settings', { auth: { externalUrl: `${ext}/pfad` } })).status, 400);
    const saved = await c.admin.patch('/api/admin/settings', { auth: { externalUrl: `${ext}/`, oidc: { redirectBase: 'external' } } });
    assert.equal(saved.status, 200);
    assert.deepEqual([saved.data.auth.externalUrl, saved.data.auth.oidc.redirectBase, saved.data.auth.oidc.redirectUri], [ext, 'external', `${ext}/api/auth/oidc/callback`]);
    // Von der lokalen Adresse aus wird die Anmeldung zuerst auf die externe Adresse umgeleitet …
    const hop = await env.client().get('/api/auth/oidc/start?returnTo=/mein-urlaub');
    assert.equal(hop.headers.get('location'), `${ext}/api/auth/oidc/start?via=1&returnTo=%2Fmein-urlaub`);
    // … und dort mit der externen Redirect-URI gestartet.
    const start = await env.client().get('/api/auth/oidc/start?via=1');
    assert.equal(new URL(start.headers.get('location')).searchParams.get('redirect_uri'), `${ext}/api/auth/oidc/callback`);
    // Schreibende Anfragen von der externen Adresse sind erlaubt, von fremden Adressen nicht.
    assert.equal((await c.admin.patch('/api/admin/settings', { auth: { oidc: { redirectBase: 'external' } } }, { headers: { origin: ext } })).status, 200);
    assert.equal((await c.admin.patch('/api/admin/settings', { auth: { oidc: { redirectBase: 'external' } } }, { headers: { origin: 'https://fremd.example.test' } })).status, 403);
    // Auch erzeugte Links (Kalender-Abo, E-Mails, Passwort-Links) verwenden die gewählte Adresse.
    assert.ok((await c.admin.get('/api/me')).data.user.icalUrl.startsWith(`${ext}/ical/`));
    assert.equal((await c.admin.patch('/api/admin/settings', { auth: { oidc: { redirectBase: 'local' } } })).status, 200);
    assert.ok((await c.admin.get('/api/me')).data.user.icalUrl.startsWith(`${env.base}/ical/`));
    // Ohne externe Adresse fällt die Auswahl auf die lokale Adresse zurück.
    const reset = await c.admin.patch('/api/admin/settings', { auth: { externalUrl: '' } });
    assert.deepEqual([reset.data.auth.oidc.redirectBase, reset.data.auth.oidc.redirectUri], ['local', `${env.base}/api/auth/oidc/callback`]);
  });

  test('unbekannte Benutzer werden beim ersten Anmelden angelegt', async () => {
    const { browser, location } = await ssoLogin({ sub: 'idp-1', email: 'Neu.Hier@example.de', email_verified: true, given_name: 'Nora', family_name: 'Neu' });
    assert.equal(location, '/mein-urlaub');
    const me = await browser.get('/api/me');
    assert.deepEqual([me.data.user.firstName, me.data.user.lastName, me.data.user.email, me.data.user.hasSso, me.data.user.hasPassword, me.data.user.departmentId], ['Nora', 'Neu', 'neu.hier@example.de', true, false, null]);
    // Zweite Anmeldung trifft dasselbe Konto
    const again = await ssoLogin({ sub: 'idp-1', email: 'geaendert@example.de', email_verified: true });
    assert.equal((await again.browser.get('/api/me')).data.user.id, me.data.user.id);
  });

  test('ohne ausdrücklich bestätigte Adresse wird kein bestehendes Konto übernommen', async () => {
    // Der Anmeldedienst liefert keine Angabe zur Bestätigung (wie Microsoft Entra ID): kein Zugriff auf das Konto des Haupt-Admins
    const taken = await ssoLogin({ sub: 'idp-angreifer', email: 'admin@example.de' });
    assert.equal(taken.location, '/login?error=oidc_email_unverified');
    assert.equal((await taken.browser.get('/api/me')).status, 401);
    assert.equal((await env.db.one("SELECT oidc_sub FROM users WHERE lower(email) = 'admin@example.de'")).oidc_sub, null);
    // Der Haupt-Admin kann festlegen, dass die Adressen des Anmeldedienstes als bestätigt gelten
    assert.equal((await c.admin.patch('/api/admin/settings', { auth: { oidc: { trustEmail: true } } })).data.auth.oidc.trustEmail, true);
    const linked = await ssoLogin({ sub: 'idp-carl', email: 'carl@example.de' });
    assert.equal((await linked.browser.get('/api/me')).data.user.id, p.carl);
    assert.equal((await c.admin.patch('/api/admin/settings', { auth: { oidc: { trustEmail: false } } })).status, 200);
    // ungültige Adressen werden nicht übernommen
    assert.equal((await ssoLogin({ sub: 'idp-kaputt', email: 'kein mail@example.de', email_verified: true })).location, '/login?error=oidc_no_email');
  });

  test('ein vorhandenes Konto mit gleicher E-Mail-Adresse wird verknüpft', async () => {
    const { browser } = await ssoLogin({ sub: 'idp-anna', email: 'anna@example.de', email_verified: true, given_name: 'Anna' });
    const me = await browser.get('/api/me');
    assert.equal(me.data.user.id, p.anna);
    assert.equal(me.data.user.hasSso, true);
  });

  test('unbestätigte E-Mail-Adresse, gefälschter Rücksprung und deaktivierte Konten werden abgewiesen', async () => {
    assert.equal((await ssoLogin({ sub: 'idp-x', email: 'ben@example.de', email_verified: false })).location, '/login?error=oidc_email_unverified');
    assert.equal((await ssoLogin({ sub: 'idp-y', email: 'ben@example.de', email_verified: true }, { tamperState: true })).location, '/login?error=oidc_failed');
    await c.admin.patch(`/api/admin/users/${p.carl}`, { active: false });
    assert.equal((await ssoLogin({ sub: 'idp-carl', email: 'carl@example.de', email_verified: true })).location, '/login?error=inactive');
  });

  test('ohne automatisches Anlegen kommen nur bekannte Benutzer hinein', async () => {
    await c.admin.patch('/api/admin/settings', { auth: { oidc: { autoCreate: false } } });
    assert.equal((await ssoLogin({ sub: 'idp-fremd', email: 'fremd@example.de', email_verified: true })).location, '/login?error=not_registered');
    assert.equal((await ssoLogin({ sub: 'idp-ben', email: 'ben@example.de', email_verified: true })).location, '/mein-urlaub');
  });

  test('sind lokale Konten abgeschaltet, bleibt dem Haupt-Admin der Notzugang mit Passwort', async () => {
    assert.equal((await c.admin.patch('/api/admin/settings', { auth: { localEnabled: false } })).status, 200);
    const password = 'geheimes-test-passwort';
    const anna = await env.client().post('/api/auth/login', { email: 'anna@example.de', password });
    assert.equal(anna.status, 403);
    assert.equal(anna.data.error.code, 'local_login_disabled');
    assert.equal((await env.client().post('/api/auth/login', { email: 'admin@example.de', password })).status, 200);
  });
});
