// Einstellungen des Haupt-Admins: Erscheinungsbild, Standorte, Abteilungen, Benutzer, Anmeldung, E-Mail, Protokoll.
import { ApiError, api, errorText } from '../api.js';
import { fmtDate, fmtDay, fmtNum, monthName, t } from '../i18n.js';
import { applyAppearance, loadMe } from '../main.js';
import { S, dataChanged, deptName, locName } from '../state.js';
import { $, busy, confirmDialog, copyText, debounce, html, icon, initials, openModal, raw, setHTML, toast } from '../ui.js';
import { logList } from './department.js';

const SECTIONS = [
  ['appearance', 'img'],
  ['locations', 'pin'],
  ['departments', 'users'],
  ['users', 'user'],
  ['rules', 'check'],
  ['auth', 'key'],
  ['mail', 'mail'],
  ['backup', 'dl'],
  ['log', 'list']
];
const ACCENTS = ['#2B63E3', '#0F766E', '#6D4AE8', '#1A7F4B', '#B4233C', '#C2410C', '#334155'];
const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'];

const closeBtn = () => html`<button class="uk-ibtn" data-close title="${t('action.close')}">${icon('x', 18)}</button>`;
const selected = cond => (cond ? raw('selected') : '');
const CALLBACK = '/api/auth/oidc/callback';
/** Liefert Schema, Host und Port einer eingetippten Adresse oder '' bei ungültiger Eingabe. */
function externalOrigin(value) {
  try {
    const url = new URL(String(value).trim());
    return ['http:', 'https:'].includes(url.protocol) ? url.origin : '';
  } catch {
    return '';
  }
}
const num = value => Number(String(value).trim().replace(',', '.'));

/** Verbindet ein Formular im Dialog mit einer Speicherfunktion; Fehler erscheinen im Element .uk-error. */
function wireForm(modal, onSave) {
  const form = modal.el.querySelector('form');
  const save = modal.el.querySelector('[data-save]');
  const submit = () =>
    busy(save, async () => {
      if (!form.reportValidity()) return;
      try {
        await onSave(form);
        modal.close();
      } catch (err) {
        modal.el.querySelector('.uk-error').textContent = errorText(err);
      }
    });
  save.addEventListener('click', submit);
  form.addEventListener('submit', e => {
    e.preventDefault();
    submit();
  });
  return form;
}

export async function mount(view, { params }) {
  let section = SECTIONS.some(s => s[0] === params[0]) ? params[0] : 'appearance';
  let seq = 0;

  setHTML(
    view,
    html`<div class="uk-scroll"><div class="uk-page wide">
      <div class="uk-ph"><div><h1>${t('nav.settings')}</h1><p class="uk-sub">${t('set.subtitle')}</p></div></div>
      <div class="set">
        <div class="set-nav">${SECTIONS.map(([key, ic]) => html`<button data-sec="${key}">${icon(ic, 16)}${t(`set.nav.${key}`)}</button>`)}</div>
        <div class="uk-stack" id="setBody"></div>
      </div>
    </div></div>`
  );
  const body = $('#setBody', view);

  const reloadShared = async () => {
    await loadMe();
    dataChanged();
  };

  async function show() {
    const current = ++seq;
    for (const b of view.querySelectorAll('.set-nav button')) {
      if (b.dataset.sec === section) b.setAttribute('aria-current', 'true');
      else b.removeAttribute('aria-current');
    }
    // Am Smartphone liegen die Bereiche in einer wischbaren Leiste: den gewählten in den Blick holen
    const nav = view.querySelector('.set-nav');
    const active = nav.querySelector('[aria-current="true"]');
    if (active && nav.scrollWidth > nav.clientWidth) nav.scrollLeft = active.offsetLeft - nav.offsetLeft - (nav.clientWidth - active.offsetWidth) / 2;
    setHTML(body, html`<div class="uk-wait"><div class="uk-spin"></div></div>`);
    try {
      const content = await RENDER[section]();
      if (current === seq) setHTML(body, content);
    } catch (err) {
      if (current === seq) setHTML(body, html`<div class="uk-card"><div class="uk-empty">${errorText(err)}</div></div>`);
    }
  }

  // ================= Erscheinungsbild =================
  let settings = null;
  const loadSettings = async () => {
    settings = await api.get('/admin/settings');
    return settings;
  };

  async function renderAppearance() {
    const s = await loadSettings();
    const a = s.appearance;
    return html`<div class="uk-card">
      <div class="uk-card-h"><h3>${t('set.nav.appearance')}</h3></div>
      <div class="uk-card-b"><div class="frm">
        <div class="uk-field"><span class="uk-label">${t('set.logo')}</span>
          <div class="drop"><span class="drop-logo ${a.logoVersion ? 'custom' : ''}">${a.logoVersion ? html`<img src="/api/public/logo?v=${a.logoVersion}" alt="">` : icon('cal', 22)}</span>
            <div data-grow><b>${t(a.logoVersion ? 'set.logoOwn' : 'set.logoDefault')}</b><span>${t('set.logoHint')}</span></div>
            <div class="row-actions"><button class="uk-btn sm" data-act="logo-pick">${icon('up', 14)}${t('set.upload')}</button>${a.logoVersion ? html`<button class="uk-ibtn sm" data-act="logo-remove" title="${t('set.logoRemove')}">${icon('trash', 15)}</button>` : ''}</div>
            <input type="file" id="logoFile" accept="${LOGO_TYPES.join(',')}" hidden>
          </div>
        </div>
        <form class="uk-field" id="nameForm"><span class="uk-label">${t('set.appName')}</span>
          <div class="uk-row"><input class="uk-input" data-grow name="appName" maxlength="60" required value="${a.appName}"><button class="uk-btn" type="submit">${t('action.save')}</button></div>
          <span class="uk-hint">${t('set.appNameHint')}</span>
        </form>
        <div class="uk-field wide"><span class="uk-label">${t('set.accent')}</span>
          <div class="sw" id="accents">${ACCENTS.map(c => html`<button data-c="${c}" data-bg="${c}" aria-pressed="${String(c === a.accent)}" title="${c}"></button>`)}<input class="uk-input hex" id="accentHex" value="${a.accent}" maxlength="7" aria-label="${t('set.accentHex')}"><button class="uk-btn sm" data-act="accent-apply">${t('set.apply')}</button></div>
          <span class="uk-hint">${t('set.accentHint')}</span>
        </div>
      </div></div>
    </div>`;
  }

  async function saveAppearance(patch) {
    const s = await api.patch('/admin/settings', { appearance: patch });
    applyAppearance(s.appearance);
    await reloadShared();
    show();
  }

  // ================= Standorte =================
  let locations = null;
  async function renderLocations() {
    locations = await api.get('/admin/locations');
    return html`<div class="uk-card">
      <div class="uk-card-h"><h3>${t('set.nav.locations')}</h3><button class="uk-btn sm" data-act="loc-new">${icon('plus', 14)}${t('set.loc.new')}</button></div>
      <div class="uk-card-b flush">${locations.locations.length
        ? html`<div class="uk-tscroll"><table class="uk-table"><thead><tr><th>${t('set.loc.name')}</th><th>${t('set.loc.state')}</th><th class="num">${t('set.members')}</th><th class="num">${t('set.loc.holidays', { year: locations.year })}</th><th></th></tr></thead><tbody>
            ${locations.locations.map(l => html`<tr><td><b>${l.name}</b></td><td>${locations.states[l.state]}</td><td class="num">${l.members}</td><td class="num">${l.holidays}</td>
              <td><div class="row-actions"><button class="uk-ibtn sm" data-act="loc-edit" data-id="${l.id}" title="${t('action.edit')}">${icon('pen', 15)}</button><button class="uk-ibtn sm" data-act="loc-del" data-id="${l.id}" title="${t('action.delete')}">${icon('trash', 15)}</button></div></td></tr>`)}
          </tbody></table></div>`
        : html`<div class="uk-empty">${t('set.loc.empty')}</div>`}</div>
    </div>
    <div class="uk-note info">${icon('info', 16)}<div>${t('set.loc.hint')}</div></div>`;
  }

  function locationDialog(existing = null) {
    const state0 = existing?.state || 'BW';
    const modal = openModal(
      html`<div class="uk-dlg-h"><h2>${t(existing ? 'set.loc.edit' : 'set.loc.new')}</h2>${closeBtn()}</div>
        <form class="uk-dlg-b uk-form">
          <div class="frm">
            <label class="uk-field"><span class="uk-label">${t('set.loc.name')}</span><input class="uk-input" name="name" maxlength="80" required value="${existing?.name || ''}"></label>
            <label class="uk-field"><span class="uk-label">${t('set.loc.state')}</span><select class="uk-select" name="state">${Object.entries(locations.states).map(([code, name]) => html`<option value="${code}" ${selected(code === state0)}>${name}</option>`)}</select></label>
          </div>
          <div id="locOpts"></div>
          <div class="uk-field"><span class="uk-label" id="holTitle"></span><div class="hol-list" id="holList"></div></div>
          <div class="uk-error"></div>
        </form>
        <div class="uk-dlg-f"><button class="uk-btn" data-close>${t('action.cancel')}</button><button class="uk-btn primary" data-save>${t('action.save')}</button></div>`,
      { size: 'md' }
    );
    const opts = { ...(existing?.options || {}) };
    const form = wireForm(modal, async f => {
      const payload = { name: f.name.value, state: f.state.value, options: opts };
      if (existing) await api.patch(`/admin/locations/${existing.id}`, payload);
      else await api.post('/admin/locations', payload);
      toast(t('toast.savedPlain'));
      await reloadShared();
      show();
    });
    async function refresh() {
      const state = form.state.value;
      const available = Object.entries(locations.options).filter(([, def]) => def.states.includes(state));
      for (const [key, def] of available) if (!(key in opts)) opts[key] = def.default;
      setHTML(
        modal.el.querySelector('#locOpts'),
        available.length ? html`<div class="uk-field"><span class="uk-label">${t('set.loc.options')}</span><div class="uk-checks">${available.map(([key]) => html`<label class="uk-check"><input type="checkbox" data-opt="${key}" ${opts[key] ? raw('checked') : ''}>${t(`set.loc.opt.${key}`)}</label>`)}</div></div>` : ''
      );
      const query = available.map(([key]) => `&${key}=${opts[key]}`).join('');
      try {
        const res = await api.get(`/admin/holidays?state=${state}&year=${locations.year}${query}`);
        modal.el.querySelector('#holTitle').textContent = t('set.loc.holidayList', { year: res.year, n: res.holidays.length });
        setHTML(modal.el.querySelector('#holList'), res.holidays.map(h => html`<div><span>${fmtDay(h.date)}</span>${t(`holiday.${h.key}`)}</div>`));
      } catch {
        /* Vorschau ist nicht entscheidend */
      }
    }
    form.addEventListener('change', e => {
      if (e.target.dataset.opt) opts[e.target.dataset.opt] = e.target.checked;
      refresh();
    });
    refresh();
  }

  // ================= Abteilungen =================
  let departments = null;
  let groups = null;
  let users = null;
  const loadUsers = async () => {
    users = await api.get('/admin/users');
    return users;
  };

  async function renderDepartments() {
    [departments, groups] = await Promise.all([api.get('/admin/departments').then(r => r.departments), api.get('/admin/groups').then(r => r.groups), loadUsers()]);
    const groupName = id => groups.find(g => g.id === id)?.name || '–';
    const deptNameOf = id => departments.find(d => d.id === id)?.name;
    const nameOf = id => {
      const u = users.users.find(x => x.id === id);
      return u ? `${u.firstName} ${u.lastName}` : null;
    };
    return html`<div class="uk-card">
      <div class="uk-card-h"><h3>${t('set.nav.departments')}</h3><button class="uk-btn sm" data-act="dep-new">${icon('plus', 14)}${t('set.dep.new')}</button></div>
      <div class="uk-card-b flush">${departments.length
        ? html`<div class="uk-tscroll"><table class="uk-table"><thead><tr><th>${t('set.dep.name')}</th><th>${t('set.grp.name')}</th><th>${t('cal.leads')}</th><th class="num">${t('set.members')}</th><th class="num">${t('dept.minStaff')}</th><th></th></tr></thead><tbody>
            ${departments.map(d => html`<tr><td><b>${d.name}</b></td><td>${groupName(d.groupId)}</td><td class="wrap">${d.leads.map(nameOf).filter(Boolean).join(', ') || '–'}</td><td class="num">${d.members}</td><td class="num">${d.minStaff || '–'}</td>
              <td><div class="row-actions"><button class="uk-ibtn sm" data-act="dep-edit" data-id="${d.id}" title="${t('action.edit')}">${icon('pen', 15)}</button><button class="uk-ibtn sm" data-act="dep-del" data-id="${d.id}" title="${t('action.delete')}">${icon('trash', 15)}</button></div></td></tr>`)}
          </tbody></table></div>`
        : html`<div class="uk-empty">${t('set.dep.empty')}</div>`}</div>
    </div>
    <div class="uk-card">
      <div class="uk-card-h"><h3>${t('set.grp.title')}</h3><button class="uk-btn sm" data-act="grp-new">${icon('plus', 14)}${t('set.grp.new')}</button></div>
      <div class="uk-card-b flush">
        <p class="uk-hint" data-pad>${t('set.grp.hint')}</p>
        ${groups.length
          ? html`<div class="uk-tscroll"><table class="uk-table"><thead><tr><th>${t('set.grp.name')}</th><th>${t('set.nav.departments')}</th><th></th></tr></thead><tbody>
              ${groups.map(g => html`<tr><td><b>${g.name}</b></td><td class="wrap">${g.departments.map(deptNameOf).filter(Boolean).join(', ') || '–'}</td>
                <td><div class="row-actions"><button class="uk-ibtn sm" data-act="grp-edit" data-id="${g.id}" title="${t('action.edit')}">${icon('pen', 15)}</button><button class="uk-ibtn sm" data-act="grp-del" data-id="${g.id}" title="${t('action.delete')}">${icon('trash', 15)}</button></div></td></tr>`)}
            </tbody></table></div>`
          : html`<div class="uk-empty">${t('set.grp.empty')}</div>`}
      </div>
    </div>`;
  }

  function departmentDialog(existing = null) {
    const leads = new Set(existing?.leads || []);
    const active = users.users.filter(u => u.active || leads.has(u.id));
    const modal = openModal(
      html`<div class="uk-dlg-h"><h2>${t(existing ? 'set.dep.edit' : 'set.dep.new')}</h2>${closeBtn()}</div>
        <form class="uk-dlg-b uk-form">
          <div class="frm">
            <label class="uk-field"><span class="uk-label">${t('set.dep.name')}</span><input class="uk-input" name="name" maxlength="80" required value="${existing?.name || ''}"></label>
            <label class="uk-field"><span class="uk-label">${t('dept.minStaff')} <em>${t('set.dep.minHint')}</em></span><input class="uk-input" name="minStaff" type="number" min="0" max="10000" step="1" required value="${existing?.minStaff ?? 0}"></label>
          </div>
          <div class="uk-field"><span class="uk-label">${t('cal.leads')} <em>${t('set.dep.leadsHint')}</em></span>
            ${active.length > 8 ? html`<input class="uk-input sm" id="leadFilter" type="search" placeholder="${t('cal.search')}">` : ''}
            <div class="uk-checks" id="leadList">${active.length
              ? active.map(u => html`<label class="uk-check" data-n="${`${u.firstName} ${u.lastName}`.toLowerCase()}"><input type="checkbox" value="${u.id}" ${leads.has(u.id) ? raw('checked') : ''}>${u.firstName} ${u.lastName}${u.departmentId ? html` <span class="uk-hint">· ${deptName(u.departmentId)}</span>` : ''}</label>`)
              : html`<div class="uk-empty">${t('set.dep.noUsers')}</div>`}</div>
          </div>
          <div class="uk-error"></div>
        </form>
        <div class="uk-dlg-f"><button class="uk-btn" data-close>${t('action.cancel')}</button><button class="uk-btn primary" data-save>${t('action.save')}</button></div>`,
      { size: 'md' }
    );
    wireForm(modal, async f => {
      const payload = { name: f.name.value, minStaff: Number(f.minStaff.value), leads: [...modal.el.querySelectorAll('#leadList input:checked')].map(i => Number(i.value)) };
      if (existing) await api.patch(`/admin/departments/${existing.id}`, payload);
      else await api.post('/admin/departments', payload);
      toast(t('toast.savedPlain'));
      await reloadShared();
      show();
    });
    modal.el.querySelector('#leadFilter')?.addEventListener('input', e => {
      const q = e.target.value.trim().toLowerCase();
      for (const row of modal.el.querySelectorAll('#leadList .uk-check')) row.hidden = Boolean(q) && !row.dataset.n.includes(q);
    });
  }

  function groupDialog(existing = null) {
    const chosen = new Set(existing?.departments || []);
    const otherGroup = d => (d.groupId && d.groupId !== existing?.id ? groups.find(g => g.id === d.groupId)?.name : null);
    const modal = openModal(
      html`<div class="uk-dlg-h"><h2>${t(existing ? 'set.grp.edit' : 'set.grp.new')}</h2>${closeBtn()}</div>
        <form class="uk-dlg-b uk-form">
          <label class="uk-field"><span class="uk-label">${t('set.grp.name')}</span><input class="uk-input" name="name" maxlength="80" required value="${existing?.name || ''}" placeholder="${t('set.grp.placeholder')}"></label>
          <div class="uk-field"><span class="uk-label">${t('set.nav.departments')} <em>${t('set.grp.depHint')}</em></span>
            <div class="uk-checks" id="grpDeps">${departments.length
              ? departments.map(d => html`<label class="uk-check"><input type="checkbox" value="${d.id}" ${chosen.has(d.id) ? raw('checked') : ''}>${d.name}${otherGroup(d) ? html` <span class="sub">${t('set.grp.inOther', { group: otherGroup(d) })}</span>` : ''}</label>`)
              : html`<div class="uk-empty">${t('set.dep.empty')}</div>`}</div>
          </div>
          <div class="uk-error"></div>
        </form>
        <div class="uk-dlg-f"><button class="uk-btn" data-close>${t('action.cancel')}</button><button class="uk-btn primary" data-save>${t('action.save')}</button></div>`,
      { size: 'md' }
    );
    wireForm(modal, async f => {
      const payload = { name: f.name.value, departments: [...modal.el.querySelectorAll('#grpDeps input:checked')].map(i => Number(i.value)) };
      if (existing) await api.patch(`/admin/groups/${existing.id}`, payload);
      else await api.post('/admin/groups', payload);
      toast(t('toast.savedPlain'));
      show();
    });
  }

  // ================= Benutzer =================
  let userFilter = '';
  function userRows() {
    const q = userFilter.trim().toLowerCase();
    const list = users.users.filter(u => !q || `${u.firstName} ${u.lastName} ${u.email}`.toLowerCase().includes(q));
    if (!list.length) return html`<tr><td colspan="7"><div class="uk-empty">${t('cal.nobody')}</div></td></tr>`;
    return list.map(u => {
      const roles = [];
      if (u.isAdmin) roles.push(html`<span class="uk-badge acc">${t('role.admin')}</span>`);
      if (u.led.length) roles.push(html`<span class="uk-badge" title="${u.led.map(deptName).filter(Boolean).join(', ')}">${t('role.leadShort')}</span>`);
      const login = [u.hasSso ? t('set.user.sso') : null, u.hasPassword ? t('set.user.password') : null].filter(Boolean).join(' + ') || (u.invited ? t('set.user.invited') : t('set.user.noLogin'));
      return html`<tr>
        <td><div class="who"><span class="uk-av">${initials(u.firstName, u.lastName)}</span><div>${u.firstName} ${u.lastName}<span class="sub">${u.email}</span></div></div></td>
        <td class="col-hide">${deptName(u.departmentId) || html`<span class="uk-badge warn">${t('set.user.unassigned')}</span>`}</td>
        <td class="col-hide">${locName(u.locationId) || '–'}</td>
        <td>${roles.length ? html`<div class="uk-row">${roles}</div>` : t('role.employee')}</td>
        <td class="col-hide">${login}</td>
        <td class="num col-hide">${fmtNum(u.annualDays)}</td>
        <td><div class="row-actions">${u.active ? '' : html`<span class="uk-badge warn">${t('set.user.inactive')}</span>`}
          <button class="uk-ibtn sm" data-act="user-invite" data-id="${u.id}" title="${t('set.user.inviteLink')}">${icon('link', 15)}</button>
          <button class="uk-ibtn sm" data-act="user-edit" data-id="${u.id}" title="${t('action.edit')}">${icon('pen', 15)}</button>
          <button class="uk-ibtn sm" data-act="user-del" data-id="${u.id}" title="${t('action.delete')}">${icon('trash', 15)}</button></div></td>
      </tr>`;
    });
  }

  async function renderUsers() {
    const [, s] = await Promise.all([loadUsers(), loadSettings()]);
    return html`<div class="uk-card">
        <div class="uk-card-h"><h3>${t('set.defaults.title')}</h3></div>
        <form class="uk-card-b" id="defaultsForm"><div class="frm">
          <label class="uk-field"><span class="uk-label">${t('set.defaults.days')}</span><input class="uk-input" name="annualDays" inputmode="decimal" required value="${fmtNum(s.defaults.annualDays)}"></label>
          <label class="uk-field"><span class="uk-label">${t('set.defaults.location')}</span><select class="uk-select" name="locationId"><option value="">${t('set.defaults.noLocation')}</option>${S.locations.map(l => html`<option value="${l.id}" ${selected(l.id === s.defaults.locationId)}>${l.name}</option>`)}</select></label>
          <div class="uk-field wide"><div class="tog"><div><b>${t('set.defaults.sickMark')}</b><span>${t('set.defaults.sickMarkHint')}</span></div><button type="button" class="switch" role="switch" data-sw="sickMark" aria-checked="${String(Boolean(s.defaults.sickMark))}" aria-label="${t('set.defaults.sickMark')}"></button></div></div>
          <div class="uk-field wide"><div class="tog"><div><b>${t('set.defaults.self')}</b><span>${t('set.defaults.selfHint')}</span></div><button type="button" class="switch" role="switch" data-sw="selfEntitlement" aria-checked="${String(Boolean(s.defaults.selfEntitlement))}" aria-label="${t('set.defaults.self')}"></button></div></div>
          <div class="uk-field wide"><div class="uk-row"><span class="uk-hint" data-grow>${t('set.defaults.hint')}</span><button class="uk-btn" type="submit">${t('action.save')}</button></div></div>
        </div></form>
      </div>
      <div class="uk-card">
        <div class="uk-card-h"><h3>${t('set.nav.users')} <span class="uk-badge">${users.users.length}</span></h3>
          <div class="uk-row"><label class="uk-search">${icon('search', 15)}<input id="userQ" type="search" placeholder="${t('cal.search')}" value="${userFilter}"></label><button class="uk-btn sm" data-act="user-new">${icon('plus', 14)}${t('set.user.new')}</button></div></div>
        <div class="uk-card-b flush"><div class="uk-tscroll"><table class="uk-table"><thead><tr><th>${t('set.user.name')}</th><th class="col-hide">${t('cal.department')}</th><th class="col-hide">${t('cal.location')}</th><th>${t('set.user.role')}</th><th class="col-hide">${t('set.user.login')}</th><th class="num col-hide">${t('set.user.days', { year: users.year })}</th><th></th></tr></thead>
          <tbody id="userRows">${userRows()}</tbody></table></div></div>
      </div>`;
  }

  function userDialog(existing = null) {
    const u = existing || { firstName: '', lastName: '', email: '', departmentId: null, locationId: settings?.defaults.locationId ?? null, isAdmin: false, active: true, annualDays: settings?.defaults.annualDays ?? 30 };
    const modal = openModal(
      html`<div class="uk-dlg-h"><h2>${t(existing ? 'set.user.edit' : 'set.user.new')}</h2>${closeBtn()}</div>
        <form class="uk-dlg-b uk-form">
          <div class="frm">
            <label class="uk-field"><span class="uk-label">${t('set.user.firstName')}</span><input class="uk-input" name="firstName" maxlength="80" required value="${u.firstName}"></label>
            <label class="uk-field"><span class="uk-label">${t('set.user.lastName')}</span><input class="uk-input" name="lastName" maxlength="80" required value="${u.lastName}"></label>
            <label class="uk-field wide"><span class="uk-label">${t('set.user.email')}</span><input class="uk-input" name="email" type="email" maxlength="254" required value="${u.email}"></label>
            <label class="uk-field"><span class="uk-label">${t('cal.department')}</span><select class="uk-select" name="departmentId"><option value="">${t('cal.noDepartment')}</option>${S.departments.map(d => html`<option value="${d.id}" ${selected(d.id === u.departmentId)}>${d.name}</option>`)}</select></label>
            <label class="uk-field"><span class="uk-label">${t('cal.location')}</span><select class="uk-select" name="locationId"><option value="">${t('set.defaults.noLocation')}</option>${S.locations.map(l => html`<option value="${l.id}" ${selected(l.id === u.locationId)}>${l.name}</option>`)}</select></label>
            <label class="uk-field"><span class="uk-label">${t('set.user.days', { year: users.year })}</span><input class="uk-input" name="annualDays" inputmode="decimal" required value="${fmtNum(u.annualDays)}"></label>
          </div>
          <div>
            <div class="tog"><div><b>${t('role.admin')}</b><span>${t('set.user.adminHint')}</span></div><button type="button" class="switch" role="switch" data-sw="isAdmin" aria-checked="${String(u.isAdmin)}" aria-label="${t('role.admin')}"></button></div>
            ${existing ? html`<div class="tog"><div><b>${t('set.user.active')}</b><span>${t('set.user.activeHint')}</span></div><button type="button" class="switch" role="switch" data-sw="active" aria-checked="${String(u.active)}" aria-label="${t('set.user.active')}"></button></div>` : ''}
          </div>
          ${existing ? '' : html`<p class="uk-hint">${t('set.user.newHint')}</p>`}
          <div class="uk-error"></div>
        </form>
        <div class="uk-dlg-f"><button class="uk-btn" data-close>${t('action.cancel')}</button><button class="uk-btn primary" data-save>${t('action.save')}</button></div>`,
      { size: 'md' }
    );
    wireForm(modal, async f => {
      const sw = name => modal.el.querySelector(`[data-sw="${name}"]`)?.getAttribute('aria-checked') === 'true';
      const payload = { firstName: f.firstName.value, lastName: f.lastName.value, email: f.email.value, departmentId: f.departmentId.value ? Number(f.departmentId.value) : null, locationId: f.locationId.value ? Number(f.locationId.value) : null, annualDays: num(f.annualDays.value), isAdmin: sw('isAdmin') };
      if (existing) await api.patch(`/admin/users/${existing.id}`, { ...payload, active: sw('active') });
      else await api.post('/admin/users', payload);
      toast(t('toast.savedPlain'));
      await reloadShared();
      show();
    });
  }

  async function inviteUser(user) {
    try {
      const res = await api.post(`/admin/users/${user.id}/invite`);
      const modal = openModal(
        html`<div class="uk-dlg-h"><h2>${t('set.user.inviteTitle', { name: `${user.firstName} ${user.lastName}` })}</h2>${closeBtn()}</div>
          <div class="uk-dlg-b">
            <p class="uk-hint">${t('set.user.inviteText', { date: fmtDate(String(res.expiresAt).slice(0, 10), { weekday: false }) })}</p>
            <div class="uk-copy"><input class="uk-input" readonly value="${res.url}"><button class="uk-btn" data-copy>${icon('copy', 15)}${t('action.copy')}</button></div>
            <div class="uk-note info">${icon(res.mailed ? 'mail' : 'info', 16)}<div>${t(res.mailed ? 'set.user.inviteMailed' : 'set.user.inviteNotMailed', { email: user.email })}</div></div>
          </div>
          <div class="uk-dlg-f"><button class="uk-btn primary" data-close>${t('action.done')}</button></div>`,
        { size: 'md' }
      );
      modal.el.querySelector('[data-copy]').addEventListener('click', async () => {
        const ok = await copyText(res.url);
        toast(ok ? t('toast.copied') : t('ical.copyFailed'), { error: !ok });
      });
      show();
    } catch (err) {
      toast(errorText(err), { error: true });
    }
  }

  // ================= Anmeldung =================
  // ================= Regeln: Genehmigung und Übertrag =================
  async function renderRules() {
    const s = await loadSettings();
    const c = s.rules.carryover;
    const [expMonth, expDay] = c.expiry ? c.expiry.split('-').map(Number) : [0, 31];
    const toggle = (name, on, title, hint) => html`<div class="tog"><div><b>${title}</b><span>${hint}</span></div><button type="button" class="switch" role="switch" data-sw="${name}" aria-checked="${String(Boolean(on))}" aria-label="${title}"></button></div>`;
    return html`<div class="uk-card">
        <div class="uk-card-h"><h3>${t('set.rules.approvalTitle')}</h3></div>
        <form class="uk-card-b uk-form" id="approvalForm">
          ${toggle('approval', s.rules.approval, t('set.rules.approval'), t('set.rules.approvalHint'))}
          <div class="uk-row"><span class="uk-hint" data-grow>${t('set.rules.approvalOff')}</span><button class="uk-btn" type="submit">${t('action.save')}</button></div>
        </form>
      </div>
      <div class="uk-card">
        <div class="uk-card-h"><h3>${t('set.rules.carryTitle')}</h3></div>
        <form class="uk-card-b uk-form" id="carryForm">
          ${toggle('enabled', c.enabled, t('set.rules.carry'), t('set.rules.carryHint'))}
          <div class="frm">
            <label class="uk-field"><span class="uk-label">${t('set.rules.maxDays')} <em>${t('set.rules.maxDaysHint')}</em></span><input class="uk-input" name="maxDays" inputmode="decimal" value="${c.maxDays == null ? '' : fmtNum(c.maxDays)}"></label>
            <label class="uk-field"><span class="uk-label">${t('set.rules.firstYear')} <em>${t('set.rules.firstYearHint')}</em></span><input class="uk-input" name="firstYear" inputmode="numeric" value="${c.firstYear ?? Number(S.today.slice(0, 4))}"></label>
            <label class="uk-field"><span class="uk-label">${t('set.rules.expMonth')}</span><select class="uk-select" name="expMonth"><option value="0">${t('set.rules.noExpiry')}</option>${Array.from({ length: 12 }, (_, i) => html`<option value="${i + 1}" ${selected(expMonth === i + 1)}>${monthName(i + 1)}</option>`)}</select></label>
            <label class="uk-field"><span class="uk-label">${t('set.rules.expDay')}</span><input class="uk-input" name="expDay" inputmode="numeric" value="${expDay}"></label>
          </div>
          <div class="uk-error"></div>
          <div class="uk-row"><span class="uk-hint" data-grow>${t('set.rules.carryNote')}</span><button class="uk-btn" type="submit">${t('action.save')}</button></div>
        </form>
      </div>`;
  }

  async function renderAuth() {
    const s = await loadSettings();
    const o = s.auth.oidc;
    return html`<div class="uk-card">
        <div class="uk-card-h"><h3>${t('set.auth.sso')}</h3></div>
        <form class="uk-card-b uk-form" id="oidcForm">
          <div class="tog"><div><b>${t('set.auth.ssoEnable')}</b><span>${t('set.auth.ssoHint')}</span></div><button type="button" class="switch" role="switch" data-sw="enabled" aria-checked="${String(o.enabled)}" aria-label="${t('set.auth.ssoEnable')}"></button></div>
          <div class="frm">
            <label class="uk-field wide"><span class="uk-label">${t('set.auth.issuer')}</span><input class="uk-input" name="issuer" type="url" maxlength="300" placeholder="https://login.example.de/" value="${o.issuer}"></label>
            <label class="uk-field"><span class="uk-label">${t('set.auth.clientId')}</span><input class="uk-input" name="clientId" maxlength="200" value="${o.clientId}" autocomplete="off"></label>
            <label class="uk-field"><span class="uk-label">${t('set.auth.clientSecret')}</span><input class="uk-input" name="clientSecret" type="password" maxlength="500" autocomplete="new-password" placeholder="${o.hasSecret ? t('set.secretSaved') : ''}"></label>
            <label class="uk-field"><span class="uk-label">${t('set.auth.buttonLabel')} <em>${t('dlg.optional')}</em></span><input class="uk-input" name="buttonLabel" maxlength="60" placeholder="${t('auth.ssoButton')}" value="${o.buttonLabel}"></label>
            <label class="uk-field"><span class="uk-label">${t('set.auth.externalUrl')} <em>${t('dlg.optional')}</em></span><input class="uk-input" name="externalUrl" type="url" maxlength="300" placeholder="https://urlaub.example.de" value="${s.auth.externalUrl}"></label>
            <div class="uk-field wide"><span class="uk-label">${t('set.auth.redirect')}</span><div class="uk-copy" data-nomargin><select class="uk-select" name="redirectBase" aria-label="${t('set.auth.redirect')}"><option value="local" ${selected(o.redirectBase !== 'external')}>${t('set.auth.redirectLocal')}: ${s.auth.baseUrl}${CALLBACK}</option>${s.auth.externalUrl ? html`<option value="external" ${selected(o.redirectBase === 'external')}>${t('set.auth.redirectExternal')}: ${s.auth.externalUrl}${CALLBACK}</option>` : ''}</select><button type="button" class="uk-btn" data-act="copy-redirect" title="${t('action.copy')}">${icon('copy', 15)}</button></div></div>
          </div>
          <div class="tog"><div><b>${t('set.auth.trustEmail')}</b><span>${t('set.auth.trustEmailHint')}</span></div><button type="button" class="switch" role="switch" data-sw="trustEmail" aria-checked="${String(o.trustEmail)}" aria-label="${t('set.auth.trustEmail')}"></button></div>
          <div class="tog"><div><b>${t('set.auth.autoCreate')}</b><span>${t('set.auth.autoCreateHint')}</span></div><button type="button" class="switch" role="switch" data-sw="autoCreate" aria-checked="${String(o.autoCreate)}" aria-label="${t('set.auth.autoCreate')}"></button></div>
          <div class="uk-error"></div>
          <div class="uk-row"><span class="uk-spacer"></span><button type="button" class="uk-btn" data-act="oidc-test">${t('set.auth.test')}</button><button class="uk-btn primary" type="submit">${t('action.save')}</button></div>
        </form>
      </div>
      <div class="uk-card">
        <div class="uk-card-h"><h3>${t('set.auth.local')}</h3></div>
        <div class="uk-card-b"><div class="tog"><div><b>${t('set.auth.localEnable')}</b><span>${t('set.auth.localHint')}</span></div><button type="button" class="switch" role="switch" data-act="local-toggle" aria-checked="${String(s.auth.localEnabled)}" aria-label="${t('set.auth.localEnable')}"></button></div></div>
      </div>`;
  }

  // ================= E-Mail =================
  async function renderMail() {
    const s = await loadSettings();
    const m = s.mail;
    return html`<div class="uk-card">
        <div class="uk-card-h"><h3>${t('set.mail.title')}</h3></div>
        <form class="uk-card-b uk-form" id="mailForm">
          <div class="tog"><div><b>${t('set.mail.enable')}</b><span>${t('set.mail.enableHint')}</span></div><button type="button" class="switch" role="switch" data-sw="enabled" aria-checked="${String(m.enabled)}" aria-label="${t('set.mail.enable')}"></button></div>
          <div class="frm">
            <label class="uk-field"><span class="uk-label">${t('set.mail.host')}</span><input class="uk-input" name="host" maxlength="200" placeholder="smtp.example.de" value="${m.host}"></label>
            <label class="uk-field"><span class="uk-label">${t('set.mail.port')}</span><input class="uk-input" name="port" type="number" min="1" max="65535" value="${m.port}"></label>
            <label class="uk-field"><span class="uk-label">${t('set.mail.security')}</span><select class="uk-select" name="security">${['starttls', 'tls', 'none'].map(v => html`<option value="${v}" ${selected(v === m.security)}>${t(`set.mail.sec.${v}`)}</option>`)}</select></label>
            <label class="uk-field"><span class="uk-label">${t('set.mail.from')}</span><input class="uk-input" name="from" type="email" maxlength="254" placeholder="urlaub@example.de" value="${m.from}"></label>
            <label class="uk-field"><span class="uk-label">${t('set.mail.user')} <em>${t('dlg.optional')}</em></span><input class="uk-input" name="user" maxlength="200" autocomplete="off" value="${m.user}"></label>
            <label class="uk-field"><span class="uk-label">${t('set.mail.password')}</span><input class="uk-input" name="password" type="password" maxlength="500" autocomplete="new-password" placeholder="${m.hasPassword ? t('set.secretSaved') : ''}"></label>
          </div>
          <div class="uk-error"></div>
          <div class="uk-row"><span class="uk-spacer"></span><button class="uk-btn primary" type="submit">${t('action.save')}</button></div>
        </form>
      </div>
      <div class="uk-card">
        <div class="uk-card-h"><h3>${t('set.mail.test')}</h3></div>
        <form class="uk-card-b" id="mailTest"><p class="uk-hint">${t('set.mail.testHint')}</p>
          <div class="uk-copy"><input class="uk-input" name="to" type="email" required value="${S.me.email}"><button class="uk-btn" type="submit">${icon('mail', 15)}${t('set.mail.send')}</button></div></form>
      </div>`;
  }

  // ================= Protokoll =================
  let logEntries = [];
  async function renderLog() {
    logEntries = (await api.get('/admin/log?limit=100')).entries;
    return logCard();
  }
  const logCard = () => html`<div class="uk-card"><div class="uk-card-h"><h3>${t('set.nav.log')}</h3></div><div class="uk-card-b flush">${logList(logEntries, S.today)}</div></div>
    ${logEntries.length && logEntries.length % 100 === 0 ? html`<div class="uk-row"><span class="uk-spacer"></span><button class="uk-btn" data-act="log-more">${t('log.more')}</button><span class="uk-spacer"></span></div>` : ''}`;

  // ================= Sicherung =================
  async function renderBackup() {
    return html`<div class="uk-card">
        <div class="uk-card-h"><h3>${t('set.bak.createTitle')}</h3></div>
        <form class="uk-card-b uk-form" id="backupForm">
          <p class="uk-hint">${t('set.bak.createHint')}</p>
          <div class="frm">
            <label class="uk-field"><span class="uk-label">${t('set.bak.password')} <em>${t('set.bak.passwordMin', { n: S.pub.minPasswordLength })}</em></span><input class="uk-input" name="password" type="password" minlength="${S.pub.minPasswordLength}" maxlength="200" required autocomplete="new-password"></label>
            <label class="uk-field"><span class="uk-label">${t('set.bak.passwordRepeat')}</span><input class="uk-input" name="repeat" type="password" maxlength="200" required autocomplete="new-password"></label>
          </div>
          <div class="uk-note warn">${icon('warn', 16)}<div>${t('set.bak.passwordWarn')}</div></div>
          <div class="uk-error"></div>
          <div class="uk-row"><span class="uk-spacer"></span><button class="uk-btn primary" type="submit">${icon('dl', 15)}${t('set.bak.create')}</button></div>
        </form>
      </div>
      <div class="uk-card">
        <div class="uk-card-h"><h3>${t('set.bak.restoreTitle')}</h3></div>
        <form class="uk-card-b uk-form" id="restoreForm">
          <p class="uk-hint">${t('set.bak.restoreHint')}</p>
          <div class="frm">
            <label class="uk-field"><span class="uk-label">${t('set.bak.file')}</span><input class="uk-input" name="file" type="file" accept=".ukb,application/octet-stream" required></label>
            <label class="uk-field"><span class="uk-label">${t('set.bak.password')}</span><input class="uk-input" name="password" type="password" maxlength="200" required autocomplete="off"></label>
          </div>
          <div class="uk-note danger">${icon('warn', 16)}<div>${t('set.bak.restoreWarn')}</div></div>
          <div class="uk-error"></div>
          <div class="uk-row"><span class="uk-spacer"></span><button class="uk-btn danger" type="submit">${icon('up', 15)}${t('set.bak.restore')}</button></div>
        </form>
      </div>`;
  }

  /** Antwort der Schnittstelle prüfen; Fehler in der Form, die errorText versteht. */
  async function checked(res) {
    if (res.ok) return res;
    const data = (res.headers.get('content-type') || '').includes('application/json') ? await res.json().catch(() => null) : null;
    throw new ApiError(res.status, data?.error?.code || `http_${res.status}`, data?.error?.details);
  }

  async function createBackupFile(form) {
    if (form.password.value !== form.repeat.value) throw new ApiError(400, 'backup_password_mismatch');
    const res = await checked(await fetch('/api/admin/backup', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: form.password.value }) }));
    const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '')?.[1] || 'urlaubskalender-sicherung.ukb';
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    form.reset();
    toast(t('set.bak.created', { rows: res.headers.get('x-backup-rows') || '?', tables: res.headers.get('x-backup-tables') || '?' }));
  }

  async function restoreBackupFile(form) {
    const file = form.file.files[0];
    if (!file) return;
    const ok = await confirmDialog({ title: t('set.bak.restoreTitle'), text: t('set.bak.confirm', { file: file.name }), confirmLabel: t('set.bak.restore'), cancelLabel: t('action.cancel'), danger: true });
    if (!ok) return;
    const res = await checked(
      await fetch('/api/admin/restore', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/octet-stream', 'X-Backup-Password': encodeURIComponent(form.password.value) }, body: file })
    );
    const out = await res.json();
    toast(t('set.bak.restored', { rows: out.rows, tables: out.tables }));
    // Mit der Wiederherstellung gelten die Anmeldungen der Sicherung: neu laden, gegebenenfalls neu anmelden
    setTimeout(() => location.assign('/'), 1800);
  }

  const RENDER = { backup: renderBackup, appearance: renderAppearance, locations: renderLocations, departments: renderDepartments, users: renderUsers, rules: renderRules, auth: renderAuth, mail: renderMail, log: renderLog };

  // ---------- Bedienung ----------
  const sw = (form, name) => form.querySelector(`[data-sw="${name}"]`).getAttribute('aria-checked') === 'true';
  const showError = (form, err) => {
    form.querySelector('.uk-error').textContent = errorText(err);
  };

  async function remove(path, text) {
    const ok = await confirmDialog({ title: t('action.delete'), text, confirmLabel: t('action.delete'), cancelLabel: t('action.cancel'), danger: true });
    if (!ok) return;
    try {
      await api.del(path);
      toast(t('toast.deleted'));
      await reloadShared();
      show();
    } catch (err) {
      toast(errorText(err), { error: true });
    }
  }

  async function onClick(e) {
    const nav = e.target.closest('[data-sec]');
    if (nav) {
      section = nav.dataset.sec;
      history.replaceState(null, '', `/einstellungen/${section}`);
      return show();
    }
    const el = e.target.closest('[data-act]');
    if (!el) return undefined;
    const act = el.dataset.act;
    const id = el.dataset.id;
    try {
      switch (act) {
        case 'logo-pick':
          return $('#logoFile', view).click();
        case 'logo-remove': {
          const s = await api.del('/admin/settings/logo');
          applyAppearance(s.appearance);
          await reloadShared();
          return show();
        }
        case 'accent-apply': {
          const value = $('#accentHex', view).value.trim();
          return saveAppearance({ accent: value.startsWith('#') ? value : `#${value}` });
        }
        case 'loc-new':
          return locationDialog();
        case 'loc-edit':
          return locationDialog(locations.locations.find(l => String(l.id) === id));
        case 'loc-del': {
          const l = locations.locations.find(x => String(x.id) === id);
          return remove(`/admin/locations/${l.id}`, t('set.loc.delete', { name: l.name }));
        }
        case 'dep-new':
          return departmentDialog();
        case 'dep-edit':
          return departmentDialog(departments.find(d => String(d.id) === id));
        case 'dep-del': {
          const d = departments.find(x => String(x.id) === id);
          return remove(`/admin/departments/${d.id}`, t('set.dep.delete', { name: d.name }));
        }
        case 'grp-new':
          return groupDialog();
        case 'grp-edit':
          return groupDialog(groups.find(g => String(g.id) === id));
        case 'grp-del': {
          const g = groups.find(x => String(x.id) === id);
          return remove(`/admin/groups/${g.id}`, t('set.grp.delete', { name: g.name }));
        }
        case 'user-new':
          return userDialog();
        case 'user-edit':
          return userDialog(users.users.find(u => String(u.id) === id));
        case 'user-invite':
          return inviteUser(users.users.find(u => String(u.id) === id));
        case 'user-del': {
          const u = users.users.find(x => String(x.id) === id);
          return remove(`/admin/users/${u.id}`, t('set.user.delete', { name: `${u.firstName} ${u.lastName}` }));
        }
        case 'copy-redirect': {
          const f = $('#oidcForm', view);
          const ok = await copyText(`${f.redirectBase.value === 'external' ? externalOrigin(f.externalUrl.value) : settings.auth.baseUrl}${CALLBACK}`);
          return toast(ok ? t('toast.copied') : t('ical.copyFailed'), { error: !ok });
        }
        case 'oidc-test':
          return busy(el, async () => {
            const res = await api.post('/admin/settings/oidc/test');
            toast(t('set.auth.testOk', { issuer: res.issuer }));
          });
        case 'local-toggle': {
          const next = el.getAttribute('aria-checked') !== 'true';
          await api.patch('/admin/settings', { auth: { localEnabled: next } });
          el.setAttribute('aria-checked', String(next));
          return toast(t('toast.savedPlain'));
        }
        case 'log-more': {
          const more = (await api.get(`/admin/log?limit=100&before=${logEntries[logEntries.length - 1].id}`)).entries;
          logEntries = [...logEntries, ...more];
          return setHTML(body, logCard());
        }
        default:
          return undefined;
      }
    } catch (err) {
      return toast(errorText(err), { error: true });
    }
  }

  async function onSubmit(e) {
    const form = e.target;
    if (!['nameForm', 'approvalForm', 'carryForm', 'defaultsForm', 'oidcForm', 'mailForm', 'mailTest', 'backupForm', 'restoreForm'].includes(form.id)) return;
    e.preventDefault();
    const button = form.querySelector('[type="submit"]');
    await busy(button, async () => {
      try {
        if (form.id === 'nameForm') {
          await saveAppearance({ appName: form.appName.value });
          toast(t('toast.savedPlain'));
        } else if (form.id === 'defaultsForm') {
          await api.patch('/admin/settings', { defaults: { annualDays: num(form.annualDays.value), locationId: form.locationId.value ? Number(form.locationId.value) : null, selfEntitlement: sw(form, 'selfEntitlement'), sickMark: sw(form, 'sickMark') } });
          toast(t('toast.savedPlain'));
          await reloadShared();
          show();
        } else if (form.id === 'approvalForm') {
          await api.patch('/admin/settings', { rules: { approval: sw(form, 'approval') } });
          toast(t('toast.savedPlain'));
          await reloadShared();
          show();
        } else if (form.id === 'carryForm') {
          const month = Number(form.expMonth.value);
          const pad = n => String(Math.trunc(Number(n)) || 0).padStart(2, '0');
          const carryover = {
            enabled: sw(form, 'enabled'),
            maxDays: form.maxDays.value.trim() ? num(form.maxDays.value) : null,
            expiry: month ? `${pad(month)}-${pad(form.expDay.value)}` : '',
            firstYear: form.firstYear.value.trim() ? Number(form.firstYear.value) : null
          };
          await api.patch('/admin/settings', { rules: { carryover } });
          toast(t('toast.savedPlain'));
          await reloadShared();
          show();
        } else if (form.id === 'oidcForm') {
          const oidc = { enabled: sw(form, 'enabled'), issuer: form.issuer.value.trim(), clientId: form.clientId.value.trim(), buttonLabel: form.buttonLabel.value.trim(), autoCreate: sw(form, 'autoCreate'), trustEmail: sw(form, 'trustEmail'), redirectBase: form.redirectBase.value };
          if (form.clientSecret.value) oidc.clientSecret = form.clientSecret.value;
          await api.patch('/admin/settings', { auth: { externalUrl: form.externalUrl.value.trim(), oidc } });
          toast(t('toast.savedPlain'));
          show();
        } else if (form.id === 'mailForm') {
          const mail = { enabled: sw(form, 'enabled'), host: form.host.value.trim(), port: Number(form.port.value), security: form.security.value, from: form.from.value.trim(), user: form.user.value.trim() };
          if (form.password.value) mail.password = form.password.value;
          await api.patch('/admin/settings', { mail });
          toast(t('toast.savedPlain'));
          await reloadShared();
          show();
        } else if (form.id === 'backupForm') {
          await createBackupFile(form);
        } else if (form.id === 'restoreForm') {
          await restoreBackupFile(form);
        } else if (form.id === 'mailTest') {
          await api.post('/admin/settings/mail/test', { to: form.to.value });
          toast(t('set.mail.sent', { email: form.to.value }));
        }
      } catch (err) {
        if (form.querySelector('.uk-error')) showError(form, err);
        else toast(errorText(err), { error: true });
      }
    });
  }

  async function onChange(e) {
    if (e.target.id === 'logoFile') {
      const file = e.target.files[0];
      if (!file) return;
      if (!LOGO_TYPES.includes(file.type)) return toast(t('error.logo_invalid'), { error: true });
      if (file.size > 512 * 1024) return toast(t('error.too_large'), { error: true });
      try {
        const s = await api.put('/admin/settings/logo', file);
        applyAppearance(s.appearance);
        await reloadShared();
        show();
      } catch (err) {
        toast(errorText(err), { error: true });
      }
    }
    return undefined;
  }

  function onAccent(e) {
    const b = e.target.closest('#accents button[data-c]');
    if (b) saveAppearance({ accent: b.dataset.c }).catch(err => toast(errorText(err), { error: true }));
  }
  /** Hält die Auswahl der Redirect-URI passend zur eingetippten externen Adresse. */
  function syncRedirectOptions(form) {
    const sel = form.redirectBase;
    const origin = externalOrigin(form.externalUrl.value);
    let opt = sel.querySelector('option[value="external"]');
    if (!origin) {
      if (opt) opt.remove();
      return;
    }
    if (!opt) {
      opt = document.createElement('option');
      opt.value = 'external';
      sel.append(opt);
    }
    opt.textContent = `${t('set.auth.redirectExternal')}: ${origin}${CALLBACK}`;
  }

  const onInput = debounce(e => {
    if (e.target.name === 'externalUrl' && e.target.form?.id === 'oidcForm') return syncRedirectOptions(e.target.form);
    if (e.target.id !== 'userQ') return;
    userFilter = e.target.value;
    setHTML($('#userRows', view), userRows());
  }, 120);

  view.addEventListener('click', onClick);
  view.addEventListener('click', onAccent);
  view.addEventListener('submit', onSubmit);
  view.addEventListener('change', onChange);
  view.addEventListener('input', onInput);

  await show();

  return () => {
    seq++;
    view.removeEventListener('click', onClick);
    view.removeEventListener('click', onAccent);
    view.removeEventListener('submit', onSubmit);
    view.removeEventListener('change', onChange);
    view.removeEventListener('input', onInput);
  };
}
