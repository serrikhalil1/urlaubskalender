// Start der Oberfläche: Rahmen (Kopfzeile, Navigation), Seitenwechsel, Sprache und Darstellung.
import { api, errorText, setUnauthorizedHandler } from './api.js';
import { getLocale, preferredLocale, setLocale, t } from './i18n.js';
import { S, deptName, isManager } from './state.js';
import { $, $$, closeAllModals, html, icon, initials, onColor, setHTML, toast } from './ui.js';

const app = $('#app');

// path: Muster der Adresse, name: Ansicht, auth: Anmeldung nötig, manager/admin: zusätzliche Rechte
const ROUTES = [
  { path: /^\/$/, name: 'cal', load: () => import('./views/calendar.js'), auth: true },
  { path: /^\/mein-urlaub$/, name: 'mine', load: () => import('./views/mine.js'), auth: true },
  { path: /^\/abteilung(?:\/(\d+))?$/, name: 'dept', load: () => import('./views/department.js'), auth: true, manager: true },
  { path: /^\/einstellungen(?:\/([a-z]+))?$/, name: 'set', load: () => import('./views/settings.js'), auth: true, admin: true },
  { path: /^\/profil$/, name: 'prof', load: () => import('./views/profile.js'), auth: true },
  { path: /^\/login$/, name: 'login', load: () => import('./views/auth.js') },
  { path: /^\/setup$/, name: 'setup', load: () => import('./views/auth.js') },
  { path: /^\/passwort\/([\w-]+)$/, name: 'password', load: () => import('./views/auth.js') }
];

let current = null; // { name, unmount }
let routeSeq = 0;
let shellKey = '';

// ---------- Erscheinungsbild ----------
export function applyAppearance({ appName, name, accent, logoVersion }) {
  const title = appName || name || 'Urlaubskalender';
  S.appName = title;
  S.accent = accent;
  S.logoVersion = logoVersion ?? null;
  document.title = title;
  if (/^#[0-9a-fA-F]{6}$/.test(accent || '')) {
    document.documentElement.style.setProperty('--uk-accent', accent);
    document.documentElement.style.setProperty('--uk-on-accent', onColor(accent));
  }
  shellKey = '';
}

export const logoHtml = (size = 16) =>
  S.logoVersion ? html`<span class="uk-logo custom"><img src="/api/public/logo?v=${S.logoVersion}" alt=""></span>` : html`<span class="uk-logo">${icon('cal', size)}</span>`;

export function setTheme(theme, save = true) {
  const value = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = value;
  try {
    localStorage.setItem('uk.theme', value);
  } catch {
    /* Speicher nicht verfügbar */
  }
  if (save && S.me) {
    S.me.theme = value;
    api.patch('/me', { theme: value }).catch(() => {});
  }
  for (const el of $$('[data-act="theme"]')) setHTML(el, icon(value === 'dark' ? 'sun' : 'moon', 17));
}
export const currentTheme = () => document.documentElement.dataset.theme || 'light';

export async function switchLocale(locale) {
  await setLocale(locale);
  if (S.me) {
    S.me.locale = locale;
    api.patch('/me', { locale }).catch(() => {});
  }
  shellKey = '';
  route();
}

/** Zahl der offenen Urlaubsanträge am Menüpunkt „Abteilung“. */
function updateRequestBadge() {
  for (const el of document.querySelectorAll('.uk-nb')) {
    el.textContent = String(S.requests || '');
    el.hidden = !S.requests;
  }
}
// Nach jeder Änderung kann sich die Zahl der offenen Anträge verschoben haben
document.addEventListener('uk:changed', async () => {
  if (!S.me || !S.approval || !isManager()) return;
  try {
    S.requests = (await api.get('/me', { quiet401: true })).requests || 0;
    updateRequestBadge();
  } catch {
    /* der Hinweis ist nicht wichtig genug für eine Fehlermeldung */
  }
});

// ---------- Anmeldung ----------
export async function loadMe() {
  try {
    const d = await api.get('/me', { quiet401: true });
    S.me = d.user;
    S.today = d.today;
    S.departments = d.departments;
    S.locations = d.locations;
    S.states = d.states;
    S.mail = d.app.mail;
    S.selfEntitlement = Boolean(d.app.selfEntitlement);
    S.sickMark = Boolean(d.app.sickMark);
    S.approval = Boolean(d.app.approval);
    S.carryover = d.app.carryover || null;
    S.requests = d.requests || 0;
    updateRequestBadge();
    applyAppearance(d.app);
    if (d.user.locale !== getLocale()) await setLocale(d.user.locale);
    setTheme(d.user.theme, false);
  } catch (err) {
    if (err.status !== 401) throw err;
    S.me = null;
  }
}

export async function logout() {
  await api.post('/auth/logout').catch(() => {});
  S.me = null;
  S.pub = await api.get('/public');
  navigate('/login', { replace: true });
}

// ---------- Rahmen ----------
function roleCaption() {
  const me = S.me;
  if (me.isAdmin) return t('role.admin');
  if (me.led.length) return t('role.lead', { department: me.led.map(deptName).filter(Boolean).join(', ') });
  return deptName(me.departmentId) || t('role.employee');
}

function navItems() {
  const items = [
    ['cal', '/', t('nav.calendar'), 'cal'],
    ['mine', '/mein-urlaub', t('nav.mine'), 'clock']
  ];
  if (isManager()) items.push(['dept', '/abteilung', t('nav.department'), 'users']);
  if (S.me.isAdmin) items.push(['set', '/einstellungen', t('nav.settings'), 'list']);
  return items;
}

function renderShell(def) {
  const key = S.me ? `app|${S.me.id}|${getLocale()}|${S.appName}|${S.logoVersion}|${S.me.led.join(',')}|${S.me.isAdmin}` : `auth|${getLocale()}|${S.appName}|${S.logoVersion}`;
  if (key !== shellKey) {
    shellKey = key;
    app.classList.toggle('is-manager', isManager());
    if (!S.me) {
      setHTML(
        app,
        html`<div class="auth-tools">
            <button class="uk-ibtn uk-lang" data-act="lang" title="${t('shell.language')}">${icon('globe', 16)}${getLocale().toUpperCase()}</button>
            <button class="uk-ibtn" data-act="theme" title="${t('shell.theme')}"></button>
          </div>
          <main class="uk-main"><section class="uk-view on" id="view"></section></main>`
      );
    } else {
      const me = S.me;
      setHTML(
        app,
        html`<header class="uk-top">
            <div class="uk-brand">${logoHtml(16)}<span>${S.appName}</span></div>
            <nav class="uk-nav" aria-label="${t('nav.main')}">${navItems().map(([name, href, label]) => html`<button data-href="${href}" data-name="${name}">${label}${name === 'dept' ? html`<span class="uk-nb" hidden></span>` : ''}</button>`)}</nav>
            <div class="uk-top-r">
              <button class="uk-btn primary" data-act="new">${icon('plus', 16)}<span class="act-long">${t('action.newAbsence')}</span><span class="act-short">${t('action.newShort')}</span></button>
              <button class="uk-ibtn uk-lang" data-act="lang" title="${t('shell.language')}">${icon('globe', 16)}${getLocale().toUpperCase()}</button>
              <button class="uk-ibtn" data-act="theme" title="${t('shell.theme')}"></button>
              <button class="uk-user" data-act="menu" title="${t('nav.profile')}" aria-haspopup="true"><span class="uk-av me lg">${initials(me.firstName, me.lastName)}</span><div><b>${me.firstName} ${me.lastName}</b><small>${roleCaption()}</small></div></button>
            </div>
          </header>
          <main class="uk-main"><section class="uk-view on" id="view"></section></main>
          <nav class="uk-tabbar" aria-label="${t('nav.main')}">
            ${navItems()
              .filter(i => i[0] !== 'set')
              .slice(0, 2)
              .map(([name, href, label, ic]) => html`<button data-href="${href}" data-name="${name}">${icon(ic, 20)}${label}</button>`)}
            <button class="fab" data-act="new" title="${t('action.newAbsence')}">${icon('plus', 22)}</button>
            ${isManager() ? html`<button data-href="/abteilung" data-name="dept">${icon('users', 20)}${t('nav.department')}<span class="uk-nb" hidden></span></button>` : ''}
            <button data-href="/profil" data-name="prof">${icon('user', 20)}${t('nav.profile')}</button>
          </nav>`
      );
    }
    setTheme(currentTheme(), false);
  }
  updateRequestBadge();
  for (const b of $$('[data-name]', app)) {
    if (b.dataset.name === def.name) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
}

function toggleMenu() {
  const existing = $('#userMenu');
  if (existing) return existing.remove();
  const me = S.me;
  const menu = document.createElement('div');
  menu.id = 'userMenu';
  menu.className = 'uk-menu';
  setHTML(
    menu,
    html`<div class="who"><b>${me.firstName} ${me.lastName}</b>${me.email}</div><hr>
      <button data-href="/profil">${icon('user', 16)}${t('nav.profile')}</button>
      ${me.isAdmin ? html`<button data-href="/einstellungen">${icon('list', 16)}${t('nav.settings')}</button>` : ''}
      <hr><button data-act="logout">${icon('logout', 16)}${t('action.logout')}</button>`
  );
  app.appendChild(menu);
}

app.addEventListener('click', async e => {
  const menu = $('#userMenu');
  if (menu && !e.target.closest('#userMenu') && !e.target.closest('[data-act="menu"]')) menu.remove();
  const link = e.target.closest('[data-href]');
  if (link) {
    $('#userMenu')?.remove();
    return navigate(link.dataset.href);
  }
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'theme') return setTheme(currentTheme() === 'dark' ? 'light' : 'dark');
  if (act === 'lang') return switchLocale(getLocale() === 'de' ? 'en' : 'de');
  if (act === 'menu') return toggleMenu();
  if (act === 'logout') return logout();
  if (act === 'new') {
    const { openAbsenceDialog } = await import('./absence-dialog.js');
    return openAbsenceDialog();
  }
});

// ---------- Seitenwechsel ----------
export function navigate(path, { replace = false } = {}) {
  if (path !== location.pathname + location.search) history[replace ? 'replaceState' : 'pushState'](null, '', path);
  return route();
}

async function route() {
  const seq = ++routeSeq;
  closeAllModals();
  $('#userMenu')?.remove();
  const path = location.pathname;
  let def = null;
  let params = [];
  for (const r of ROUTES) {
    const m = r.path.exec(path);
    if (m) {
      def = r;
      params = m.slice(1);
      break;
    }
  }
  if (!def) return navigate('/', { replace: true });
  if (S.pub.setupRequired && def.name !== 'setup') return navigate('/setup', { replace: true });
  if (!S.pub.setupRequired && def.name === 'setup') return navigate('/login', { replace: true });
  if (def.auth && !S.me) return navigate(path === '/' ? '/login' : `/login?weiter=${encodeURIComponent(path)}`, { replace: true });
  if (S.me && (def.name === 'login' || def.name === 'setup')) return navigate('/', { replace: true });
  if ((def.manager && !isManager()) || (def.admin && !S.me.isAdmin)) return navigate('/', { replace: true });

  current?.unmount?.();
  current = null;
  renderShell(def);
  const view = $('#view');
  setHTML(view, html`<div class="uk-wait"><div class="uk-spin"></div></div>`);
  try {
    const mod = await def.load();
    if (seq !== routeSeq) return;
    const unmount = await mod.mount(view, { name: def.name, params, navigate });
    if (seq !== routeSeq) return unmount?.();
    current = { name: def.name, unmount };
  } catch (err) {
    if (seq !== routeSeq) return;
    console.error(err);
    setHTML(view, html`<div class="uk-empty">${errorText(err)}</div>`);
  }
}

window.addEventListener('popstate', route);
setUnauthorizedHandler(() => {
  if (!S.me) return;
  S.me = null;
  toast(t('error.sessionExpired'), { error: true });
  navigate('/login', { replace: true });
});

// ---------- Start ----------
(async () => {
  try {
    await setLocale(preferredLocale());
    S.pub = await api.get('/public');
    applyAppearance(S.pub);
    await loadMe();
    await route();
  } catch (err) {
    console.error(err);
    setHTML(app, html`<div class="uk-empty">${errorText(err)}</div>`);
  }
})();
