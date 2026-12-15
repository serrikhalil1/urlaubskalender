// Passwörter, Zufalls-Tokens und Verschlüsselung gespeicherter Zugangsdaten.
import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt);
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 96 * 1024 * 1024 };
const KEYLEN = 64;

export const MIN_PASSWORD_LENGTH = 12;

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password, salt, KEYLEN, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function verifyPassword(password, stored) {
  if (typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, saltB64, hashB64] = parts;
  const expected = Buffer.from(hashB64, 'base64');
  let actual;
  try {
    actual = await scrypt(password, Buffer.from(saltB64, 'base64'), expected.length, { N: Number(n), r: Number(r), p: Number(p), maxmem: SCRYPT.maxmem });
  } catch {
    return false;
  }
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
export const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');

/** Vergleicht zwei Zeichenketten ohne Laufzeitunterschied. */
export function safeEqual(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}

/** Gut ablesbarer Einmal-Code für die Ersteinrichtung, z. B. K7PM-2XQD-9FRT. */
export function setupCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(12);
  let out = '';
  for (let i = 0; i < 12; i++) {
    out += alphabet[bytes[i] % alphabet.length];
    if (i % 4 === 3 && i < 11) out += '-';
  }
  return out;
}

function deriveKey(appSecret, purpose) {
  return Buffer.from(crypto.hkdfSync('sha256', appSecret, 'urlaubskalender', purpose, 32));
}

/** Verschlüsselt einen Text mit AES-256-GCM. Ergebnis: v1.<iv>.<tag>.<daten> (Base64url). */
export function seal(plain, appSecret, purpose = 'settings') {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(appSecret, purpose), iv);
  const data = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), data.toString('base64url')].join('.');
}

/** Entschlüsselt einen mit seal() erzeugten Wert. Liefert null, wenn er nicht (mehr) lesbar ist. */
export function unseal(sealed, appSecret, purpose = 'settings') {
  if (typeof sealed !== 'string') return null;
  const parts = sealed.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') return null;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', deriveKey(appSecret, purpose), Buffer.from(parts[1], 'base64url'));
    decipher.setAuthTag(Buffer.from(parts[2], 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(parts[3], 'base64url')), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

const MAX_LIMITER_KEYS = 100000;

/** Schlüssel für die Zugriffsbegrenzung je Absender: IPv6-Adressen zählen als ihr /64-Netz, weil ein Anschluss das ganze Netz besitzt. */
export function clientKey(ip) {
  const s = String(ip || '');
  if (!s.includes(':') || s.startsWith('::ffff:')) return s;
  const [head, tail = ''] = s.split('::');
  const groups = head.split(':').filter(Boolean);
  if (s.includes('::')) while (groups.length + tail.split(':').filter(Boolean).length < 8) groups.push('0');
  return `${groups.slice(0, 4).join(':')}::/64`;
}

/** Einfache Zugriffsbegrenzung im Arbeitsspeicher: höchstens `limit` Versuche je Schlüssel im Zeitfenster. */
export function createLimiter({ limit, windowMs }) {
  const hits = new Map();
  const timer = setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [key, list] of hits) {
      const kept = list.filter(t => t > cutoff);
      if (kept.length) hits.set(key, kept);
      else hits.delete(key);
    }
  }, Math.min(windowMs, 60000));
  timer.unref();
  return {
    /** Zählt einen Versuch und meldet, ob er noch erlaubt ist. */
    take(key) {
      const now = Date.now();
      // Obergrenze für den Speicher: Ist sie erreicht, werden unbekannte Schlüssel abgelehnt statt unbegrenzt gesammelt
      if (!hits.has(key) && hits.size >= MAX_LIMITER_KEYS) return false;
      const list = (hits.get(key) || []).filter(t => t > now - windowMs);
      if (list.length >= limit) {
        hits.set(key, list);
        return false;
      }
      list.push(now);
      hits.set(key, list);
      return true;
    },
    reset(key) {
      hits.delete(key);
    },
    stop() {
      clearInterval(timer);
    }
  };
}
