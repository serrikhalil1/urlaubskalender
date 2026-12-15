// Profil: Sichtbarkeit, Sprache, Darstellung, Benachrichtigungen, Kalender-Abo, Passwort.
import { visButtons, visPreview } from '../absence-dialog.js';
import { api, errorText } from '../api.js';
import { getLocale, t } from '../i18n.js';
import { currentTheme, logout, setTheme, switchLocale } from '../main.js';
import { S, dataChanged, deptName } from '../state.js';
import { $, busy, confirmDialog, copyText, html, icon, pressOnly, setHTML, toast } from '../ui.js';

export async function mount(view) {
  const me = S.me;
  const isLead = me.led.length > 0;

  function render() {
    const dept = deptName(me.departmentId);
    setHTML(
      view,
      html`<div class="uk-scroll"><div class="uk-page">
        <div class="uk-ph"><div><h1>${t('nav.profile')}</h1><p class="uk-sub">${me.firstName} ${me.lastName} · ${me.email}</p></div>
          <button class="uk-btn" data-act="logout">${icon('logout', 16)}${t('action.logout')}</button></div>
        <div class="uk-cols">
          <div class="uk-stack">
            <div class="uk-card">
              <div class="uk-card-h"><h3>${t('prof.visTitle')}</h3></div>
              <div class="uk-card-b">
                <p class="uk-hint" data-mb>${t('prof.visIntro')}</p>
                <div class="vis">
                  <div class="vis-r"><span>${me.groupName ? t('vis.deptGroup', { group: me.groupName }) : t('vis.dept')}</span><div class="uk-seg" data-vis="visDept">${visButtons(me.visDept)}</div></div>
                  <div class="vis-r"><span>${t('vis.company')}</span><div class="uk-seg" data-vis="visCompany">${visButtons(me.visCompany)}</div></div>
                </div>
                <div class="vis-pre">
                  <div><span>${dept ? t('prof.seenByDept', { department: dept }) : t('prof.seenByDeptNone')}</span><div id="preDept">${visPreview(me.visDept)}</div></div>
                  <div><span>${t('prof.seenByCompany')}</span><div id="preCompany">${visPreview(me.visCompany)}</div></div>
                </div>
                <div class="uk-note info" data-mt>${icon('info', 16)}<div>${t('prof.visNote')}</div></div>
              </div>
            </div>
            ${S.mail
              ? html`<div class="uk-card">
                  <div class="uk-card-h"><h3>${t('prof.mailTitle')}</h3></div>
                  <div class="uk-card-b" data-tight>
                    <div class="tog"><div><b>${t('prof.notifyOwn')}</b><span>${t('prof.notifyOwnHint')}</span></div><button class="switch" role="switch" data-notify="notifyOwn" aria-checked="${String(me.notifyOwn)}" aria-label="${t('prof.notifyOwn')}"></button></div>
                    ${isLead ? html`<div class="tog"><div><b>${t('prof.notifyDept')}</b><span>${t('prof.notifyDeptHint')}</span></div><button class="switch" role="switch" data-notify="notifyDept" aria-checked="${String(me.notifyDept)}" aria-label="${t('prof.notifyDept')}"></button></div>` : ''}
                  </div>
                </div>`
              : ''}
          </div>
          <div class="uk-stack">
            <div class="uk-card">
              <div class="uk-card-h"><h3>${t('prof.langTitle')}</h3></div>
              <div class="uk-card-b"><div class="vis">
                <div class="vis-r"><span>${t('prof.language')}</span><div class="uk-seg" id="pLang"><button data-v="de" aria-pressed="${String(getLocale() === 'de')}">Deutsch</button><button data-v="en" aria-pressed="${String(getLocale() === 'en')}">English</button></div></div>
                <div class="vis-r"><span>${t('prof.theme')}</span><div class="uk-seg" id="pTheme"><button data-v="light" aria-pressed="${String(currentTheme() === 'light')}">${t('prof.light')}</button><button data-v="dark" aria-pressed="${String(currentTheme() === 'dark')}">${t('prof.dark')}</button></div></div>
              </div></div>
            </div>
            <div class="uk-card">
              <div class="uk-card-h"><h3>${t('ical.title')}</h3></div>
              <div class="uk-card-b"><p class="uk-hint">${t('ical.hintProfile')}</p>
                <div class="uk-copy"><input class="uk-input" id="icalUrl" readonly value="${me.icalUrl}" aria-label="${t('ical.url')}"><button class="uk-btn" data-act="copy">${icon('copy', 15)}${t('action.copy')}</button></div>
                <button class="uk-btn sm" data-act="ical-new" data-mt>${t('ical.newLink')}</button></div>
            </div>
            ${me.hasPassword
              ? html`<div class="uk-card">
                  <div class="uk-card-h"><h3>${t('prof.passwordTitle')}</h3></div>
                  <form class="uk-card-b uk-form" id="pwForm">
                    <label class="uk-field"><span class="uk-label">${t('prof.passwordCurrent')}</span><input class="uk-input" name="current" type="password" autocomplete="current-password" required></label>
                    <label class="uk-field"><span class="uk-label">${t('prof.passwordNew')} <em>${t('auth.passwordMin', { n: S.pub.minPasswordLength })}</em></span><input class="uk-input" name="password" type="password" autocomplete="new-password" minlength="${S.pub.minPasswordLength}" required></label>
                    <div class="uk-error"></div>
                    <div class="uk-row"><span class="uk-spacer"></span><button class="uk-btn" type="submit">${t('prof.passwordSave')}</button></div>
                  </form>
                </div>`
              : ''}
          </div>
        </div>
      </div></div>`
    );
  }

  async function save(patch) {
    try {
      await api.patch('/me', patch);
      Object.assign(me, patch);
      dataChanged();
    } catch (err) {
      toast(errorText(err), { error: true });
      render();
    }
  }

  async function onClick(e) {
    const b = e.target.closest('button');
    if (!b) return undefined;
    const vis = b.closest('[data-vis]');
    if (vis) {
      const key = vis.dataset.vis;
      pressOnly(vis, b.dataset.v);
      setHTML($(key === 'visDept' ? '#preDept' : '#preCompany', view), visPreview(b.dataset.v));
      return save({ [key]: b.dataset.v });
    }
    if (b.closest('#pLang')) return b.dataset.v === getLocale() ? undefined : switchLocale(b.dataset.v);
    if (b.closest('#pTheme')) {
      setTheme(b.dataset.v);
      return pressOnly($('#pTheme', view), b.dataset.v);
    }
    if (b.dataset.notify) {
      const next = b.getAttribute('aria-checked') !== 'true';
      b.setAttribute('aria-checked', String(next));
      return save({ [b.dataset.notify]: next });
    }
    const act = b.dataset.act;
    if (act === 'logout') return logout();
    if (act === 'copy') {
      const ok = await copyText(me.icalUrl);
      return toast(ok ? t('ical.copied') : t('ical.copyFailed'), { error: !ok });
    }
    if (act === 'ical-new') {
      const ok = await confirmDialog({ title: t('ical.newLink'), text: t('ical.newLinkText'), confirmLabel: t('ical.newLink'), cancelLabel: t('action.cancel') });
      if (!ok) return undefined;
      try {
        const res = await api.post('/me/ical-token');
        me.icalUrl = res.icalUrl;
        $('#icalUrl', view).value = res.icalUrl;
        toast(t('ical.renewed'));
      } catch (err) {
        toast(errorText(err), { error: true });
      }
    }
    return undefined;
  }

  async function onSubmit(e) {
    if (e.target.id !== 'pwForm') return;
    e.preventDefault();
    const form = e.target;
    await busy(form.querySelector('[type="submit"]'), async () => {
      try {
        await api.post('/me/password', { current: form.current.value, password: form.password.value });
        form.reset();
        form.querySelector('.uk-error').textContent = '';
        toast(t('prof.passwordSaved'));
      } catch (err) {
        form.querySelector('.uk-error').textContent = errorText(err);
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
