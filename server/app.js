// Baut die Anwendung zusammen: Sicherheitskopfzeilen, Schnittstellen, Oberfläche.
import express from 'express';
import helmet from 'helmet';
import path from 'node:path';
import { ROOT } from './config.js';
import { todayISO } from './dates.js';
import { HttpError } from './http.js';
import { createMailer } from './mail.js';
import { createOidc } from './oidc.js';
import { adminRoutes } from './routes/admin.js';
import { authRoutes } from './routes/auth.js';
import { calendarRoutes } from './routes/calendar.js';
import { departmentRoutes } from './routes/departments.js';
import { icalRoutes } from './routes/ical.js';
import { meRoutes } from './routes/me.js';
import { configureTimezone } from './repo.js';
import { setupCode } from './security.js';
import { isSecureRequest, originCheck, sessionMiddleware } from './sessions.js';
import { createSettingsStore } from './settings.js';

const PUBLIC_DIR = path.join(ROOT, 'public');

export async function createApp({ db, config, mailTransportFactory = null, log = console.log }) {
  configureTimezone(config.timezone);
  const settings = createSettingsStore(db, config);
  const app = { db, config, settings, state: { setupCode: null } };
  app.mailer = createMailer({ db, settings, config, transportFactory: mailTransportFactory });
  app.oidc = createOidc({ settings, config });

  // Solange es keinen Benutzer gibt, läuft die Ersteinrichtung; der Code dafür steht nur im Serverprotokoll.
  if ((await db.one('SELECT count(*)::int AS n FROM users')).n === 0) {
    app.state.setupCode = setupCode();
    log(`\n  Ersteinrichtung: ${config.baseUrl}/setup\n  Einrichtungs-Code: ${app.state.setupCode}\n`);
  }

  const server = express();
  server.disable('x-powered-by');
  if (config.trustProxy !== false) server.set('trust proxy', config.trustProxy);

  server.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'"],
          imgSrc: ["'self'", 'data:', 'blob:'],
          fontSrc: ["'self'"],
          connectSrc: ["'self'"],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
          frameAncestors: ["'none'"]
        }
      },
      crossOriginEmbedderPolicy: false,
      referrerPolicy: { policy: 'same-origin' },
      hsts: config.secureCookies ? { maxAge: 15552000, includeSubDomains: false } : false
    })
  );

  // HSTS auch dann, wenn BASE_URL http ist, die Anfrage aber über die externe https-Adresse kam
  if (!config.secureCookies) {
    server.use(async (req, res, next) => {
      if (await isSecureRequest(req, config, settings)) res.set('Strict-Transport-Security', 'max-age=15552000');
      next();
    });
  }

  const withToday = (req, res, next) => {
    req.today = config.fixedToday || todayISO(config.timezone);
    next();
  };

  // ---- Schnittstelle ----
  const api = express.Router();
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  api.use(withToday);
  api.use(originCheck(config, settings));
  api.use(express.json({ limit: '100kb' }));
  api.use(sessionMiddleware(app));
  api.use(authRoutes(app));
  api.use(meRoutes(app));
  api.use(calendarRoutes(app));
  api.use(departmentRoutes(app));
  api.use('/admin', adminRoutes(app));
  api.use((req, res) => res.status(404).json({ error: { code: 'not_found' } }));
  server.use('/api', api);

  // ---- Kalender-Abo ----
  server.use('/ical', withToday, icalRoutes(app));

  // ---- Oberfläche ----
  server.use(
    express.static(PUBLIC_DIR, {
      index: false,
      setHeaders(res, file) {
        res.set('Cache-Control', file.includes(`${path.sep}fonts${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache');
      }
    })
  );
  // Alle übrigen Seitenaufrufe liefern die Anwendung selbst (die Navigation geschieht im Browser).
  server.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (path.extname(req.path)) return res.status(404).type('text/plain').send('Nicht gefunden');
    res.set('Cache-Control', 'no-cache');
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  // ---- Fehler ----
  server.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err instanceof HttpError) return res.status(err.status).json({ error: { code: err.code, details: err.details } });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: { code: 'too_large' } });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: { code: 'invalid_json' } });
    console.error(err);
    res.status(500).json({ error: { code: 'internal' } });
  });

  // ---- Aufräumen: abgelaufene Sitzungen und Links, alte E-Mails, alte Fehlversuche ----
  async function housekeeping() {
    try {
      await db.query('DELETE FROM sessions WHERE expires_at < now()');
      await db.query("DELETE FROM password_tokens WHERE expires_at < now() - interval '1 day'");
      await db.query("DELETE FROM mail_outbox WHERE created_at < now() - interval '30 days'");
      await db.query("DELETE FROM rate_limit_hits WHERE at < now() - interval '1 day'");
    } catch (err) {
      console.error('Aufräumen:', err.message);
    }
  }
  let timer = null;

  return {
    server,
    app,
    startBackground() {
      app.mailer.start();
      housekeeping();
      timer = setInterval(housekeeping, 3600000);
      timer.unref();
    },
    stop() {
      app.mailer.stop();
      if (timer) clearInterval(timer);
    }
  };
}
