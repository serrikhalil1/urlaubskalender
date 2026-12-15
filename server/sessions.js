// Anmeldesitzungen: zufälliges Token im Cookie, in der Datenbank steht nur dessen Hash.
import { fail, parseCookies } from './http.js';
import { loadSessionUser } from './repo.js';
import { randomToken, sha256 } from './security.js';

export const SESSION_COOKIE = 'uk_session';

/**
 * Ob die Anfrage über HTTPS kam: BASE_URL ist https, der vorgeschaltete Proxy meldet https, oder die Anfrage ging an
 * die in den Einstellungen hinterlegte externe https-Adresse. Dann erhalten Cookies das Kennzeichen „Secure“.
 */
export async function isSecureRequest(req, config, settings) {
  if (config.secureCookies || req.secure) return true;
  const external = (await settings.get()).auth.externalUrl;
  if (!external || !external.startsWith('https://')) return false;
  return req.host === new URL(external).host;
}

function cookieOptions(config, secure) {
  return { httpOnly: true, sameSite: 'lax', secure, path: '/', maxAge: config.sessionDays * 86400000 };
}

export async function createSession({ db, config, settings }, res, userId) {
  const token = randomToken(32);
  await db.query("INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + $3 * interval '1 day')", [sha256(token), userId, config.sessionDays]);
  await db.query('UPDATE users SET last_login_at = now() WHERE id = $1', [userId]);
  res.cookie(SESSION_COOKIE, token, cookieOptions(config, await isSecureRequest(res.req, config, settings)));
}

export async function destroySession({ db, config, settings }, req, res) {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (token) await db.query('DELETE FROM sessions WHERE id = $1', [sha256(token)]);
  res.clearCookie(SESSION_COOKIE, { httpOnly: true, sameSite: 'lax', secure: await isSecureRequest(req, config, settings), path: '/' });
}

/** Liest die Sitzung und stellt den angemeldeten Benutzer als req.user bereit (sonst null). */
export function sessionMiddleware({ db, config, settings }) {
  return async (req, res, next) => {
    req.user = null;
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (!token) return next();
    const id = sha256(token);
    const user = await loadSessionUser(db, id, config.sessionMaxDays);
    if (!user) return next();
    req.user = user;
    req.sessionId = id;
    // Sitzung höchstens einmal pro Stunde verlängern
    if (Date.now() - new Date(user.last_seen_at).getTime() > 3600000) {
      await db.query("UPDATE sessions SET last_seen_at = now(), expires_at = now() + $2 * interval '1 day' WHERE id = $1", [id, config.sessionDays]);
      res.cookie(SESSION_COOKIE, token, cookieOptions(config, await isSecureRequest(req, config, settings)));
    }
    next();
  };
}

export function requireAuth(req, res, next) {
  if (!req.user) fail(401, 'not_authenticated');
  next();
}

export function requireAdmin(req, res, next) {
  if (!req.user) fail(401, 'not_authenticated');
  if (!req.user.is_admin) fail(403, 'forbidden');
  next();
}

/**
 * Schutz vor fremd ausgelösten Anfragen: Schreibende Zugriffe müssen von der eigenen Adresse stammen
 * und als JSON bzw. Datei-Upload gesendet werden (kein einfaches HTML-Formular).
 */
export function originCheck(config, settings) {
  return async (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    const origin = req.headers.origin;
    if (origin && origin !== config.baseUrl) {
      const external = (await settings.get()).auth.externalUrl;
      if (!external || origin !== external) fail(403, 'bad_origin');
    }
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin' && site !== 'none') fail(403, 'bad_origin');
    const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    const hasBody = Number(req.headers['content-length'] || 0) > 0 || req.headers['transfer-encoding'];
    // application/octet-stream: Sicherungsdatei bei der Wiederherstellung (kein Formular kann diesen Typ fremd auslösen)
    if (hasBody && type !== 'application/json' && type !== 'application/octet-stream' && !type.startsWith('image/')) fail(415, 'unsupported_media_type');
    next();
  };
}
