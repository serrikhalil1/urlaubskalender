// Anmeldung, Ersteinrichtung und Passwort festlegen.
import { api, errorText } from '../api.js';
import { has, t } from '../i18n.js';
import { loadMe, logoHtml } from '../main.js';
import { S } from '../state.js';
import { $, busy, html, icon, openModal, setHTML, toast } from '../ui.js';

const frame = content => html`<div class="auth"><div class="auth-brand">${logoHtml(18)}<span>${S.appName}</span></div><div class="uk-card auth-card">${content}</div></div>`;

/** Rücksprungziel nach der Anmeldung: nur Pfade der eigenen Anwendung. */
function returnTo() {
  const value = new URLSearchParams(location.search).get('weiter') || '/';
  return /^\/(?![/\\])[\w\-./?=&%]*$/.test(value) ? value : '/';
}

export async function mount(view, ctx) {
  if (ctx.name === 'setup') return mountSetup(view, ctx);
  if (ctx.name === 'password') return mountPassword(view, ctx);
  return mountLogin(view, ctx);
}

// ---------- Anmeldung ----------
function mountLogin(view, { navigate }) {
  const pub = S.pub;
  const code = new URLSearchParams(location.search).get('error');
  let showLocal = pub.auth.local || !pub.auth.oidc;

  function render() {
    setHTML(
      view,
      frame(html`<h1>${t('auth.loginTitle')}</h1><p class="uk-sub">${t('auth.loginSub')}</p>
        ${code ? html`<div class="uk-note danger" data-mb>${icon('warn', 16)}<div>${has(`error.${code}`) ? t(`error.${code}`) : t('error.oidc_failed')}</div></div>` : ''}
        ${pub.auth.oidc ? html`<a class="uk-btn primary block" href="/api/auth/oidc/start?returnTo=${encodeURIComponent(returnTo())}">${icon('key', 16)}${pub.auth.oidcLabel || t('auth.ssoButton')}</a>` : ''}
        ${pub.auth.oidc && showLocal ? html`<div class="auth-sep">${t('auth.or')}</div>` : ''}
        ${showLocal
          ? html`<form class="uk-form" id="loginForm">
              <label class="uk-field"><span class="uk-label">${t('auth.email')}</span><input class="uk-input" name="email" type="email" autocomplete="username" required ${pub.auth.oidc ? '' : html`autofocus`}></label>
              <label class="uk-field"><span class="uk-label">${t('auth.password')}</span><input class="uk-input" name="password" type="password" autocomplete="current-password" required></label>
              <div class="uk-error"></div>
              <button class="uk-btn ${pub.auth.oidc ? '' : 'primary'} block" type="submit">${t('auth.loginButton')}</button>
            </form>
            ${pub.mail ? html`<div class="auth-foot"><button class="uk-link" data-act="forgot">${t('auth.forgot')}</button></div>` : ''}`
          : html`<div class="auth-foot"><button class="uk-link" data-act="local">${t('auth.adminLogin')}</button></div>`}`)
    );
  }

  function forgotDialog() {
    const modal = openModal(
      html`<div class="uk-dlg-h"><h2>${t('auth.forgotTitle')}</h2><button class="uk-ibtn" data-close title="${t('action.close')}">${icon('x', 18)}</button></div>
        <form class="uk-dlg-b uk-form">
          <p class="uk-hint">${t('auth.forgotText')}</p>
          <label class="uk-field"><span class="uk-label">${t('auth.email')}</span><input class="uk-input" name="email" type="email" required autofocus></label>
          <div class="uk-error"></div>
        </form>
        <div class="uk-dlg-f"><button class="uk-btn" data-close>${t('action.cancel')}</button><button class="uk-btn primary" data-save>${t('auth.forgotSend')}</button></div>`,
      { size: 'sm' }
    );
    const form = modal.el.querySelector('form');
    const send = () =>
      busy(modal.el.querySelector('[data-save]'), async () => {
        if (!form.reportValidity()) return;
        try {
          await api.post('/auth/password/forgot', { email: form.email.value });
          modal.close();
          toast(t('auth.forgotSent'));
        } catch (err) {
          form.querySelector('.uk-error').textContent = errorText(err);
        }
      });
    modal.el.querySelector('[data-save]').addEventListener('click', send);
    form.addEventListener('submit', e => {
      e.preventDefault();
      send();
    });
  }

  function onClick(e) {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'local') {
      showLocal = true;
      render();
    } else if (act === 'forgot') {
      forgotDialog();
    }
  }
  async function onSubmit(e) {
    if (e.target.id !== 'loginForm') return;
    e.preventDefault();
    const form = e.target;
    await busy(form.querySelector('[type="submit"]'), async () => {
      try {
        await api.post('/auth/login', { email: form.email.value, password: form.password.value }, { quiet401: true });
        await loadMe();
        navigate(returnTo(), { replace: true });
      } catch (err) {
        form.querySelector('.uk-error').textContent = errorText(err);
        form.password.value = '';
        form.password.focus();
      }
    });
  }
  view.addEventListener('click', onClick);
  view.addEventListener('submit', onSubmit);
  render();
  return () => {
    view.removeEventListener('click', onClick);
    view.removeEventListener('submit', onSubmit);
  };
}

// ---------- Ersteinrichtung ----------
function mountSetup(view, { navigate }) {
  setHTML(
    view,
    frame(html`<h1>${t('setup.title')}</h1><p class="uk-sub">${t('setup.sub')}</p>
      <form class="uk-form" id="setupForm">
        <label class="uk-field"><span class="uk-label">${t('setup.code')} <em>${t('setup.codeHint')}</em></span><input class="uk-input code" name="code" required autocomplete="off" autofocus placeholder="XXXX-XXXX-XXXX"></label>
        <div class="frm">
          <label class="uk-field"><span class="uk-label">${t('set.user.firstName')}</span><input class="uk-input" name="firstName" maxlength="80" required autocomplete="given-name"></label>
          <label class="uk-field"><span class="uk-label">${t('set.user.lastName')}</span><input class="uk-input" name="lastName" maxlength="80" required autocomplete="family-name"></label>
        </div>
        <label class="uk-field"><span class="uk-label">${t('auth.email')}</span><input class="uk-input" name="email" type="email" required autocomplete="username"></label>
        <label class="uk-field"><span class="uk-label">${t('auth.password')} <em>${t('auth.passwordMin', { n: S.pub.minPasswordLength })}</em></span><input class="uk-input" name="password" type="password" minlength="${S.pub.minPasswordLength}" required autocomplete="new-password"></label>
        <div class="uk-error"></div>
        <button class="uk-btn primary block" type="submit">${t('setup.submit')}</button>
      </form>`)
  );
  async function onSubmit(e) {
    if (e.target.id !== 'setupForm') return;
    e.preventDefault();
    const f = e.target;
    await busy(f.querySelector('[type="submit"]'), async () => {
      try {
        await api.post('/setup', { code: f.code.value, firstName: f.firstName.value, lastName: f.lastName.value, email: f.email.value, password: f.password.value }, { quiet401: true });
        S.pub = await api.get('/public');
        await loadMe();
        toast(t('setup.done'));
        navigate('/einstellungen/locations', { replace: true });
      } catch (err) {
        f.querySelector('.uk-error').textContent = errorText(err);
      }
    });
  }
  view.addEventListener('submit', onSubmit);
  return () => view.removeEventListener('submit', onSubmit);
}

// ---------- Passwort festlegen (Einladung oder Zurücksetzen) ----------
async function mountPassword(view, { params, navigate }) {
  const token = params[0];
  let info;
  try {
    info = await api.get(`/auth/password/token/${encodeURIComponent(token)}`, { quiet401: true });
  } catch (err) {
    setHTML(view, frame(html`<h1>${t('pw.invalidTitle')}</h1><p class="uk-sub">${err.code === 'token_invalid' ? t('pw.invalidText') : errorText(err)}</p><button class="uk-btn block" data-go>${t('pw.toLogin')}</button>`));
    const go = () => navigate(S.me ? '/' : '/login', { replace: true });
    $('[data-go]', view).addEventListener('click', go);
    return undefined;
  }
  setHTML(
    view,
    frame(html`<h1>${t(info.kind === 'invite' ? 'pw.inviteTitle' : 'pw.resetTitle')}</h1><p class="uk-sub">${t('pw.sub', { name: info.firstName, email: info.email })}</p>
      <form class="uk-form" id="pwSet">
        <input type="email" name="username" autocomplete="username" value="${info.email}" hidden>
        <label class="uk-field"><span class="uk-label">${t('pw.new')} <em>${t('auth.passwordMin', { n: S.pub.minPasswordLength })}</em></span><input class="uk-input" name="password" type="password" minlength="${S.pub.minPasswordLength}" required autocomplete="new-password" autofocus></label>
        <label class="uk-field"><span class="uk-label">${t('pw.repeat')}</span><input class="uk-input" name="repeat" type="password" required autocomplete="new-password"></label>
        <div class="uk-error"></div>
        <button class="uk-btn primary block" type="submit">${t('pw.submit')}</button>
      </form>`)
  );
  async function onSubmit(e) {
    if (e.target.id !== 'pwSet') return;
    e.preventDefault();
    const f = e.target;
    const error = f.querySelector('.uk-error');
    if (f.password.value !== f.repeat.value) {
      error.textContent = t('pw.mismatch');
      return;
    }
    await busy(f.querySelector('[type="submit"]'), async () => {
      try {
        await api.post('/auth/password/set', { token, password: f.password.value }, { quiet401: true });
        await loadMe();
        toast(t('pw.done'));
        navigate('/', { replace: true });
      } catch (err) {
        error.textContent = errorText(err);
      }
    });
  }
  view.addEventListener('submit', onSubmit);
  return () => view.removeEventListener('submit', onSubmit);
}
