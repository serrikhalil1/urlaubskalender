// Single Sign-on über OpenID Connect (Authorization Code Flow mit PKCE).
import * as client from 'openid-client';
import { fail, parseCookies } from './http.js';
import { seal, sha256, unseal } from './security.js';
import { isSecureRequest } from './sessions.js';

const TX_COOKIE = 'uk_oidc';
const TX_PATH = '/api/auth/oidc';
const TX_MAX_AGE = 10 * 60 * 1000;

export function createOidc({ settings, config }) {
  let cached = null;
  const CALLBACK = '/api/auth/oidc/callback';

  /** Adresse, über die die Anmeldung läuft: BASE_URL oder die in den Einstellungen gewählte externe Adresse. */
  const base = () => settings.baseUrl();

  /** Prüft die Adresse des Anmeldedienstes. Unverschlüsseltes http ist nur lokal bzw. außerhalb des Produktivbetriebs erlaubt. */
  function issuerUrl(value) {
    let url;
    try {
      url = new URL(value);
    } catch {
      fail(400, 'oidc_invalid_issuer');
    }
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && (local || !config.isProd))) fail(400, 'oidc_insecure_issuer');
    return url;
  }

  async function discover({ issuer, clientId, secret }) {
    const url = issuerUrl(issuer);
    const options = { timeout: 15, ...(url.protocol === 'http:' ? { execute: [client.allowInsecureRequests] } : {}) };
    return client.discovery(url, clientId, secret || undefined, secret ? undefined : client.None(), options);
  }

  /** Verbindungsdaten des Anmeldedienstes (zwischengespeichert, solange sich die Einstellungen nicht ändern). */
  async function configuration() {
    const o = (await settings.get()).auth.oidc;
    if (!o.enabled || !o.issuer || !o.clientId) return null;
    const secret = await settings.oidcSecret();
    const key = `${o.issuer}|${o.clientId}|${sha256(secret)}`;
    if (cached?.key === key) return cached.value;
    const value = await discover({ issuer: o.issuer, clientId: o.clientId, secret });
    cached = { key, value };
    return value;
  }

  return {
    base,
    redirectUri: origin => `${origin}${CALLBACK}`,
    invalidate() {
      cached = null;
    },
    /** Prüft Zugangsdaten, ohne sie zu speichern (Schaltfläche „Verbindung prüfen“). */
    async test(params) {
      const cfg = await discover(params);
      return { issuer: cfg.serverMetadata().issuer };
    },

    /** Startet die Anmeldung: merkt sich den Vorgang in einem verschlüsselten Cookie und liefert die Adresse des Anmeldedienstes. */
    async start(res, returnTo) {
      const cfg = await configuration();
      if (!cfg) fail(404, 'oidc_disabled');
      const origin = await base();
      const verifier = client.randomPKCECodeVerifier();
      const state = client.randomState();
      const nonce = client.randomNonce();
      const url = client.buildAuthorizationUrl(cfg, {
        redirect_uri: `${origin}${CALLBACK}`,
        scope: 'openid profile email',
        code_challenge: await client.calculatePKCECodeChallenge(verifier),
        code_challenge_method: 'S256',
        state,
        nonce
      });
      const tx = seal(JSON.stringify({ verifier, state, nonce, returnTo, origin, t: Date.now() }), config.appSecret, 'oidc');
      res.cookie(TX_COOKIE, tx, { httpOnly: true, sameSite: 'lax', secure: await isSecureRequest(res.req, config, settings), path: TX_PATH, maxAge: TX_MAX_AGE });
      return url.href;
    },

    /** Schließt die Anmeldung ab und liefert die bestätigten Angaben des Anmeldedienstes. */
    async finish(req, res) {
      const cfg = await configuration();
      if (!cfg) fail(404, 'oidc_disabled');
      const raw = unseal(parseCookies(req.headers.cookie)[TX_COOKIE], config.appSecret, 'oidc');
      res.clearCookie(TX_COOKIE, { httpOnly: true, sameSite: 'lax', secure: await isSecureRequest(req, config, settings), path: TX_PATH });
      let tx = null;
      try {
        tx = raw ? JSON.parse(raw) : null;
      } catch {
        tx = null;
      }
      if (!tx || Date.now() - tx.t > TX_MAX_AGE) fail(400, 'oidc_expired');

      const tokens = await client.authorizationCodeGrant(cfg, new URL(req.originalUrl, tx.origin || config.baseUrl), {
        pkceCodeVerifier: tx.verifier,
        expectedState: tx.state,
        expectedNonce: tx.nonce,
        idTokenExpected: true
      });
      let claims = { ...tokens.claims() };
      if ((!claims.email || !claims.given_name) && tokens.access_token && cfg.serverMetadata().userinfo_endpoint) {
        try {
          claims = { ...(await client.fetchUserInfo(cfg, tokens.access_token, claims.sub)), ...claims, sub: claims.sub };
        } catch {
          /* Angaben aus dem ID-Token genügen */
        }
      }
      return { claims, returnTo: tx.returnTo };
    }
  };
}
