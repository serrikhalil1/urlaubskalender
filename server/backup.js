// Sicherung und Wiederherstellung des gesamten Datenbestands für den Haupt-Admin.
//
// Eine Sicherung ist ein vollständiges Abbild aller Tabellen (jede Zeile so, wie PostgreSQL sie selbst als JSON
// ausgibt), der Zählerstände und der Liste der angewendeten Migrationen. Sie wird komprimiert und mit einem
// Kennwort verschlüsselt (scrypt + AES-256-GCM). Die Wiederherstellung läuft in einer einzigen Transaktion:
// Entweder steht danach exakt der gesicherte Stand in der Datenbank, oder es ändert sich nichts.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { fail } from './http.js';
import { seal, unseal } from './security.js';

const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');
const MAGIC = Buffer.from('UKBACKUP1\n', 'ascii');
const FORMAT = 1;
const KDF = { N: 32768, r: 8, p: 1 };
const MAX_PLAIN_BYTES = 400 * 1024 * 1024;
const scrypt = promisify(crypto.scrypt);
const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);

const ident = name => `"${String(name).replace(/"/g, '""')}"`;
const sha256 = text => crypto.createHash('sha256').update(text).digest('hex');
const deriveKey = (password, salt, kdf = KDF) => scrypt(password.normalize('NFKC'), salt, 32, { N: kdf.N, r: kdf.r, p: kdf.p, maxmem: 256 * 1024 * 1024 });

// ---------- Verschlüsselung ----------
async function encrypt(plain, password, meta) {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const header = Buffer.from(`${JSON.stringify({ format: FORMAT, kdf: 'scrypt', ...KDF, salt: salt.toString('base64'), iv: iv.toString('base64'), ...meta })}\n`, 'utf8');
  const cipher = crypto.createCipheriv('aes-256-gcm', await deriveKey(password, salt), iv);
  // Kopfzeile mit absichern: Wer sie verändert, macht die Sicherung ungültig
  cipher.setAAD(Buffer.concat([MAGIC, header]));
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([MAGIC, header, body, cipher.getAuthTag()]);
}

async function decrypt(file, password) {
  if (!Buffer.isBuffer(file) || file.length < MAGIC.length + 40 || !file.subarray(0, MAGIC.length).equals(MAGIC)) fail(400, 'backup_invalid');
  const end = file.indexOf(0x0a, MAGIC.length);
  if (end < 0 || end > MAGIC.length + 2000) fail(400, 'backup_invalid');
  let head;
  try {
    head = JSON.parse(file.subarray(MAGIC.length, end).toString('utf8'));
  } catch {
    fail(400, 'backup_invalid');
  }
  const pow2 = n => Number.isInteger(n) && n >= 1024 && n <= 1048576 && (n & (n - 1)) === 0;
  if (head.format !== FORMAT || head.kdf !== 'scrypt' || !pow2(head.N) || !Number.isInteger(head.r) || head.r < 1 || head.r > 16 || !Number.isInteger(head.p) || head.p < 1 || head.p > 4) fail(400, 'backup_invalid');
  if (typeof head.salt !== 'string' || typeof head.iv !== 'string' || Buffer.from(head.iv, 'base64').length !== 12) fail(400, 'backup_invalid');
  const body = file.subarray(end + 1, file.length - 16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', await deriveKey(password, Buffer.from(head.salt, 'base64'), head), Buffer.from(head.iv, 'base64'));
  decipher.setAAD(file.subarray(0, end + 1));
  decipher.setAuthTag(file.subarray(file.length - 16));
  try {
    return Buffer.concat([decipher.update(body), decipher.final()]);
  } catch {
    // Falsches Kennwort und beschädigte Datei lassen sich nicht unterscheiden
    return fail(400, 'backup_wrong_password');
  }
}

// ---------- Abbild der Datenbank ----------
const tableNames = async q => (await q.many("SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY 1")).map(r => r.name);
const sequenceNames = async q => (await q.many("SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'S' ORDER BY 1")).map(r => r.name);

/** Liest alle Tabellen und Zählerstände. Jede Zeile bleibt der Text, den PostgreSQL liefert – nichts wird umgerechnet. Die Sitzung muss auf UTC stehen. */
async function snapshot(q) {
  const tables = {};
  const hashes = {};
  for (const name of await tableNames(q)) {
    const rows = (await q.many(`SELECT to_jsonb(t)::text AS row FROM ${ident(name)} t`)).map(r => r.row).sort();
    tables[name] = rows;
    hashes[name] = sha256(rows.join('\n'));
  }
  const sequences = {};
  for (const name of await sequenceNames(q)) {
    const s = await q.one(`SELECT last_value::text AS last, is_called AS called FROM ${ident(name)}`);
    sequences[name] = { last: s.last, called: s.called };
  }
  return { tables, hashes, sequences };
}

/** Tabellen so ordnen, dass verwiesene Tabellen vor den verweisenden gefüllt werden. */
async function insertOrder(q, names) {
  const deps = await q.many(
    `SELECT c.conrelid::regclass::text AS child, c.confrelid::regclass::text AS parent FROM pg_constraint c
     JOIN pg_namespace n ON n.oid = c.connamespace WHERE c.contype = 'f' AND n.nspname = 'public'`
  );
  const plain = s => s.replace(/^public\./, '').replace(/^"|"$/g, '');
  const parents = new Map(names.map(n => [n, new Set()]));
  for (const d of deps) {
    const child = plain(d.child);
    const parent = plain(d.parent);
    if (child !== parent && parents.has(child) && parents.has(parent)) parents.get(child).add(parent);
  }
  const order = [];
  const left = new Set(names);
  while (left.size) {
    const ready = [...left].filter(n => [...parents.get(n)].every(p => !left.has(p))).sort();
    if (!ready.length) throw new Error('Zirkuläre Verweise zwischen Tabellen, Wiederherstellung nicht möglich.');
    for (const n of ready) {
      order.push(n);
      left.delete(n);
    }
  }
  return order;
}

const migrationFiles = async () => (await fs.readdir(MIGRATIONS_DIR)).filter(f => f.endsWith('.sql')).sort();

/** Erstellt eine verschlüsselte Sicherung des gesamten Datenbestands. */
export async function createBackup({ db, settings, config }, password, { appVersion = '' } = {}) {
  const [oidcClientSecret, mailPassword] = [await settings.oidcSecret(), await settings.mailPassword()];
  const snap = await db.tx(async q => {
    // Ein in sich stimmiger Stand über alle Tabellen hinweg
    await q.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await q.query("SET LOCAL TIME ZONE 'UTC'");
    return snapshot(q);
  });
  const created = new Date().toISOString();
  const migrations = (snap.tables.schema_migrations || []).map(r => JSON.parse(r).version).sort();
  const payload = {
    format: FORMAT,
    created,
    appVersion,
    migrations,
    ...snap,
    // Gespeicherte Zugangsdaten sind an den Schlüssel dieser Installation (APP_SECRET) gebunden. Damit die Sicherung
    // auch auf einem anderen Server vollständig ist, liegen sie hier zusätzlich im Klartext – innerhalb der Verschlüsselung.
    secrets: { oidcClientSecret, mailPassword }
  };
  const rows = Object.values(snap.tables).reduce((n, list) => n + list.length, 0);
  const file = await encrypt(await gzip(Buffer.from(JSON.stringify(payload), 'utf8'), { level: 9 }), password, { created, tables: Object.keys(snap.tables).length, rows });
  return { file, created, tables: Object.keys(snap.tables).length, rows, baseUrl: config.baseUrl };
}

/**
 * Stellt eine Sicherung wieder her und ersetzt dabei den gesamten Datenbestand.
 * Ablauf in einer Transaktion: Tabellen entfernen, Struktur im Stand der Sicherung anlegen, Zeilen und Zählerstände
 * einspielen, Ergebnis gegen die Prüfsummen der Sicherung vergleichen, erst dann eine neuere Struktur nachziehen.
 */
export async function restoreBackup({ db, settings, oidc, config }, file, password) {
  let payload;
  try {
    // Obergrenze für den entpackten Inhalt, damit eine präparierte Datei den Arbeitsspeicher nicht füllt
    payload = JSON.parse((await gunzip(await decrypt(file, password), { maxOutputLength: MAX_PLAIN_BYTES })).toString('utf8'));
  } catch (err) {
    if (err.status) throw err;
    fail(400, 'backup_invalid');
  }
  if (payload.format !== FORMAT || !payload.tables || !payload.hashes || !Array.isArray(payload.migrations)) fail(400, 'backup_invalid');

  const files = await migrationFiles();
  const unknown = payload.migrations.filter(m => !files.includes(m));
  // Eine Sicherung aus einer neueren Fassung der Anwendung lässt sich hier nicht einspielen
  if (unknown.length) fail(409, 'backup_newer', { migrations: unknown.join(', ') });

  const result = await db.tx(async q => {
    await q.query('SELECT pg_advisory_xact_lock(727274001)');
    // Zeitstempel einheitlich in UTC ausgeben, damit die Prüfsummen nicht von der Zeitzone des Servers abhängen
    await q.query("SET LOCAL TIME ZONE 'UTC'");
    for (const name of await tableNames(q)) await q.query(`DROP TABLE IF EXISTS ${ident(name)} CASCADE`);

    // Struktur genau in dem Stand anlegen, den die Sicherung hatte
    await q.query('CREATE TABLE schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    for (const m of files.filter(f => payload.migrations.includes(f))) await q.query(await fs.readFile(path.join(MIGRATIONS_DIR, m), 'utf8'));

    const present = await tableNames(q);
    const missing = Object.keys(payload.tables).filter(n => !present.includes(n));
    if (missing.length) fail(400, 'backup_invalid', { tables: missing.join(', ') });
    // Migrationen können Tabellen vorbelegen; maßgeblich ist allein der Inhalt der Sicherung
    await q.query(`TRUNCATE ${present.map(ident).join(', ')} CASCADE`);

    let rows = 0;
    for (const name of await insertOrder(q, present)) {
      const list = payload.tables[name] || [];
      if (!list.length) continue;
      rows += list.length;
      // In Portionen, damit auch große Tabellen als Parameter passen
      for (let i = 0; i < list.length; i += 2000) {
        await q.query(
          `INSERT INTO ${ident(name)} OVERRIDING SYSTEM VALUE
           SELECT r.* FROM jsonb_array_elements($1::jsonb) AS e(row), jsonb_populate_record(NULL::${ident(name)}, e.row) AS r`,
          [`[${list.slice(i, i + 2000).join(',')}]`]
        );
      }
    }
    const sequences = await sequenceNames(q);
    for (const [name, s] of Object.entries(payload.sequences || {})) {
      if (sequences.includes(name)) await q.query('SELECT setval($1::regclass, $2::bigint, $3::boolean)', [ident(name), s.last, s.called]);
    }

    // Kontrolle: Der eingespielte Stand muss Zeile für Zeile der Sicherung entsprechen
    const check = await snapshot(q);
    const differing = Object.keys({ ...payload.hashes, ...check.hashes }).filter(n => payload.hashes[n] !== check.hashes[n]);
    if (differing.length) fail(500, 'backup_verify_failed', { tables: differing.join(', ') });
    for (const [name, s] of Object.entries(payload.sequences || {})) {
      const now = check.sequences[name];
      if (!now || now.last !== s.last || now.called !== s.called) fail(500, 'backup_verify_failed', { tables: name });
    }

    // Zugangsdaten nur dann neu verschlüsseln, wenn sie mit dem Schlüssel dieser Installation nicht lesbar sind
    await resealSecrets(q, payload.secrets || {}, config.appSecret);

    // Ist die Anwendung neuer als die Sicherung, die Struktur jetzt auf den aktuellen Stand bringen
    const pending = files.filter(f => !payload.migrations.includes(f));
    for (const m of pending) {
      await q.query(await fs.readFile(path.join(MIGRATIONS_DIR, m), 'utf8'));
      await q.query('INSERT INTO schema_migrations (version) VALUES ($1)', [m]);
    }
    return { tables: Object.keys(payload.tables).length, rows, created: payload.created, migrated: pending };
  });

  settings.invalidate();
  oidc.invalidate();
  return result;
}

async function resealSecrets(q, secrets, appSecret) {
  const row = name => q.one('SELECT value FROM settings WHERE key = $1', [name]);
  const auth = (await row('auth'))?.value;
  const sealedOidc = auth?.oidc?.clientSecret;
  if (sealedOidc && secrets.oidcClientSecret && !unseal(sealedOidc, appSecret)) {
    auth.oidc.clientSecret = seal(secrets.oidcClientSecret, appSecret);
    await q.query("UPDATE settings SET value = $1 WHERE key = 'auth'", [JSON.stringify(auth)]);
  }
  const mail = (await row('mail'))?.value;
  if (mail?.password && secrets.mailPassword && !unseal(mail.password, appSecret)) {
    mail.password = seal(secrets.mailPassword, appSecret);
    await q.query("UPDATE settings SET value = $1 WHERE key = 'mail'", [JSON.stringify(mail)]);
  }
}
