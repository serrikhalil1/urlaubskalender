// Firmenweite Einstellungen (Tabelle settings). Zugangsdaten werden verschlüsselt gespeichert.
import { seal, unseal } from './security.js';

export const DEFAULT_ACCENT = '#2B63E3';

const DEFAULTS = {
  appearance: { appName: 'Urlaubskalender', accent: DEFAULT_ACCENT },
  auth: {
    localEnabled: true,
    // Zweite Adresse, unter der die Anwendung von außen erreichbar ist (z. B. https://urlaub.example.de), oder ''
    externalUrl: '',
    // redirectBase: 'local' (BASE_URL) oder 'external' (externalUrl) – bestimmt die Redirect-URI für Single Sign-on
    oidc: { enabled: false, issuer: '', clientId: '', clientSecret: null, buttonLabel: '', autoCreate: false, trustEmail: false, redirectBase: 'local' }
  },
  mail: { enabled: false, host: '', port: 587, security: 'starttls', user: '', password: null, from: '' },
  // sickMark: private Angaben am eigenen Eintrag – Krank-Markierung für „abwesend“ und eine kurze Notiz. Beides sieht nur
  // die Person selbst (ab Werk aus: dann speichert die Anwendung keine Gesundheitsdaten).
  // selfEntitlement: Mitarbeiter dürfen ihren Jahresanspruch selbst eintragen (ab Werk aus, weil sich damit die Kontingentgrenze verschieben lässt)
  defaults: { annualDays: 30, locationId: null, selfEntitlement: false, sickMark: false },
  // approval: Urlaub, den Mitarbeiter für sich eintragen, gilt erst nach Genehmigung durch Teamleitung oder Haupt-Admin.
  // carryover: Resturlaub geht ins Folgejahr über. maxDays = Obergrenze (null = unbegrenzt), expiry = Verfallstag des
  // Übertrags im Folgejahr als 'MM-DD' ('' = kein Verfall), firstYear = erstes Jahr, dessen Resturlaub übertragen wird.
  rules: { approval: false, carryover: { enabled: false, maxDays: null, expiry: '03-31', firstYear: null } }
};

function merge(base, extra) {
  const out = { ...base };
  for (const [key, value] of Object.entries(extra || {})) {
    out[key] = value && typeof value === 'object' && !Array.isArray(value) && base[key] && typeof base[key] === 'object' ? merge(base[key], value) : value;
  }
  return out;
}

export function createSettingsStore(db, config) {
  let cache = null;

  async function load() {
    if (cache) return cache;
    const rows = await db.many('SELECT key, value FROM settings');
    const stored = Object.fromEntries(rows.map(r => [r.key, r.value]));
    cache = {
      appearance: merge(DEFAULTS.appearance, stored.appearance),
      auth: merge(DEFAULTS.auth, stored.auth),
      mail: merge(DEFAULTS.mail, stored.mail),
      defaults: merge(DEFAULTS.defaults, stored.defaults),
      rules: merge(DEFAULTS.rules, stored.rules)
    };
    return cache;
  }

  return {
    get: load,
    invalidate() {
      cache = null;
    },
    /** Speichert einen Abschnitt vollständig neu. */
    async save(section, value, q = db) {
      if (!(section in DEFAULTS)) throw new Error(`Unbekannter Einstellungsabschnitt: ${section}`);
      await q.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [section, JSON.stringify(value)]);
      cache = null;
    },
    /** Adresse für Links und Single Sign-on: BASE_URL oder die in den Einstellungen gewählte externe Adresse. */
    async baseUrl() {
      const a = (await load()).auth;
      return a.oidc.redirectBase === 'external' && a.externalUrl ? a.externalUrl : config.baseUrl;
    },
    encrypt: plain => seal(plain, config.appSecret),
    decrypt: sealed => unseal(sealed, config.appSecret),
    /** Entschlüsseltes Client-Secret des Anmeldedienstes (oder ''). */
    async oidcSecret() {
      const s = await load();
      return s.auth.oidc.clientSecret ? unseal(s.auth.oidc.clientSecret, config.appSecret) || '' : '';
    },
    async mailPassword() {
      const s = await load();
      return s.mail.password ? unseal(s.mail.password, config.appSecret) || '' : '';
    }
  };
}
