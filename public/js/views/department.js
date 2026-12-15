// Ansicht der Teamleitung: Kontingente, Urlaubssperren, Betriebsferien, Mindestbesetzung, Protokoll, CSV-Export.
import { decideRequest, openAbsenceDialog } from '../absence-dialog.js';
import { api, errorText } from '../api.js';
import { fmtDate, fmtNum, fmtRange, fmtWhen, t, tn } from '../i18n.js';
import { S, dataChanged } from '../state.js';
import { $, busy, confirmDialog, html, icon, initials, openModal, raw, setHTML, toast } from '../ui.js';

/** Text eines Protokolleintrags: Hauptzeile und Zusatz. */
export function logText(e) {
  const d = e.details || {};
  const type = d.type ? t(`type.${d.type}`) : '';
  const range = d.start ? fmtRange(d.start, d.end) : '';
  const days = d.days != null ? tn('unit.days', d.days) : '';
  const forWhom = e.subject && e.subject !== e.actor;
  switch (e.action) {
    case 'absence.approve':
    case 'absence.reject':
      return [t(`log.${e.action}`, { type, subject: e.subject }), [range, days, d.note].filter(Boolean).join(' · ')];
    case 'absence.create':
      return [t(d.pending ? 'log.absence.request' : forWhom ? 'log.absence.createFor' : 'log.absence.create', { type, subject: e.subject }), [range, days].filter(Boolean).join(' · ')];
    case 'absence.update':
      return [t(forWhom ? 'log.absence.updateFor' : 'log.absence.update', { type, subject: e.subject }), `${range}${d.before ? ` (${t('log.before')}: ${fmtRange(d.before.start, d.before.end)})` : ''}`];
    case 'absence.cancel':
      return [t(forWhom ? 'log.absence.cancelFor' : 'log.absence.cancel', { type, subject: e.subject }), [range, days].filter(Boolean).join(' · ')];
    case 'entitlement.update':
      return [t('log.entitlement', { subject: e.subject, year: d.year }), `${d.before ? `${fmtNum(d.before.days)} → ` : ''}${tn('unit.days', d.days)}${d.correction ? ` · ${t('dept.correction')} ${d.correction > 0 ? '+' : ''}${fmtNum(d.correction)}` : ''}${d.note ? ` · ${d.note}` : ''}`];
    case 'department.minstaff':
      return [t('log.minStaff', { department: d.department }), `${d.before} → ${d.minStaff}`];
    case 'block.create':
    case 'block.update':
    case 'block.delete':
    case 'companyholiday.create':
    case 'companyholiday.update':
    case 'companyholiday.delete':
      return [t(`log.${e.action}`, { name: d.name }), `${range}${d.companyWide ? ` · ${t('dept.companyWide')}` : ''}`];
    case 'user.create':
      return [t(d.sso ? 'log.user.createSso' : d.setup ? 'log.user.setup' : 'log.user.create', { subject: e.subject }), d.email || ''];
    case 'user.update':
      return [t('log.user.update', { subject: e.subject }), ''];
    case 'user.delete':
      return [t('log.user.delete', { subject: d.name }), ''];
    case 'user.invite':
      return [t('log.user.invite', { subject: e.subject }), ''];
    case 'department.create':
    case 'department.update':
    case 'department.delete':
    case 'group.create':
    case 'group.update':
    case 'group.delete':
    case 'location.create':
    case 'location.update':
    case 'location.delete':
      return [t(`log.${e.action}`, { name: d.name }), ''];
    case 'backup.create':
      return [t('log.backup.create'), ''];
    case 'settings.update':
      return [t('log.settings'), (d.sections || []).map(s => t(`log.section.${s}`)).join(', ')];
    default:
      return [e.action, ''];
  }
}

export function logList(entries, today) {
  if (!entries.length) return html`<div class="uk-empty">${t('log.empty')}</div>`;
  return entries.map(e => {
    const [main, extra] = logText(e);
    return html`<div class="log-i"><div class="log-t">${fmtWhen(e.at, today)}</div><div class="log-m"><b>${e.actor}</b> ${main}${extra ? html`<br><span>${extra}</span>` : ''}</div></div>`;
  });
}

export async function mount(view, { params }) {
  const me = S.me;
  let managed = [];
  try {
    managed = (await api.get('/departments/managed')).departments;
  } catch (err) {
    setHTML(view, html`<div class="uk-empty">${errorText(err)}</div>`);
    return undefined;
  }
  if (!managed.length) {
    setHTML(view, html`<div class="uk-scroll"><div class="uk-page"><div class="uk-empty">${t('dept.none')}</div></div></div>`);
    return undefined;
  }
  const wanted = params[0] ? Number(params[0]) : null;
  let deptId = managed.find(d => d.id === wanted)?.id ?? managed.find(d => d.id === me.departmentId)?.id ?? managed[0].id;
  let year = Number(S.today.slice(0, 4));
  let tab = 'quota';
  let data = null;
  let log = null;
  let seq = 0;

  setHTML(
    view,
    html`<div class="uk-scroll"><div class="uk-page wide">
      <div class="pg-head">
        <div class="cal-head">
          <div class="cal-title">
            <button class="uk-ibtn b" data-year="-1" title="${t('mine.prevYear')}">${icon('left', 16)}</button>
            <button class="uk-ibtn b" data-year="1" title="${t('mine.nextYear')}">${icon('right', 16)}</button>
            <h1>${managed.length > 1
              ? html`<label class="h-pick" title="${t('dept.switch')}"><span id="dName"></span>${icon('down', 16)}<select id="dSelect" aria-label="${t('cal.department')}">${managed.map(d => html`<option value="${d.id}">${d.name}</option>`)}</select></label>`
              : html`<span id="dName"></span>`}<span class="h-year" id="dYear"></span></h1>
            <button class="uk-btn sm" data-act="thisyear">${t('cal.today')}</button>
          </div>
          <div class="cal-tools uk-ph-a">
            <a class="uk-btn" id="dCsv" download>${icon('dl', 15)}${t('dept.csv')}</a>
            <button class="uk-btn" data-act="newfor">${icon('plus', 16)}${t('dept.enterFor')}</button>
          </div>
        </div>
        <p class="uk-sub" id="dSub"></p>
      </div>
      <div class="uk-tiles" id="dTiles"></div>
      <div class="uk-tabs" id="dTabs" role="tablist">
        <button role="tab" data-t="quota">${t('dept.tab.quota')}</button>
        <button role="tab" data-t="requests" id="dReqTab" hidden>${t('dept.tab.requests')}<span class="uk-nb" id="dReqN" hidden></span></button>
        <button role="tab" data-t="rules">${t('dept.tab.rules')}</button>
        <button role="tab" data-t="log">${t('dept.tab.log')}</button>
      </div>
      <div id="dBody"></div>
    </div></div>`
  );
  if (managed.length > 1) $('#dSelect', view).value = String(deptId);

  async function load() {
    const current = ++seq;
    try {
      const result = await api.get(`/departments/${deptId}/overview?year=${year}`);
      if (current !== seq) return;
      data = result;
      S.today = result.today;
      if (tab === 'log') await loadLog();
      if (current !== seq) return;
      render();
    } catch (err) {
      if (current !== seq) return;
      setHTML($('#dBody', view), html`<div class="uk-empty">${errorText(err)}</div>`);
    }
  }

  async function loadLog() {
    log = (await api.get(`/departments/${deptId}/log?limit=100`)).entries;
  }

  function render() {
    const d = data;
    const dept = d.department;
    $('#dName', view).textContent = dept.name;
    $('#dYear', view).textContent = String(year);
    $('#dSub', view).textContent = `${tn('dept.members', d.members.length)}${d.leads.length ? ` · ${t('cal.leads')}: ${d.leads.join(', ')}` : ''}`;
    $('#dCsv', view).href = `/api/departments/${dept.id}/export.csv?year=${year}`;

    const info = d.todayInfo;
    const low = d.understaffed;
    setHTML(
      $('#dTiles', view),
      html`${info
          ? html`<div class="uk-tile"><span>${t('dept.tile.present')}</span><b>${info.present == null ? '–' : fmtNum(info.present)}<small>${t('dept.of', { n: info.total })}</small></b><em>${info.away.length ? t('dept.tile.away', { names: info.away.join(', ') }) : t('dept.tile.allPresent')}</em></div>`
          : ''}
        <div class="uk-tile"><span>${t('dept.tile.planned', { year })}</span><b>${fmtNum(d.totals.planned)}<small>${t('unit.daysLabel')}</small></b><em>${t('dept.tile.plannedHint')}</em></div>
        <div class="uk-tile"><span>${t('dept.tile.free')}</span><b>${fmtNum(d.totals.free)}<small>${t('unit.daysLabel')}</small></b><em>${S.carryover && year >= S.carryover.firstYear ? t('dept.tile.carries', { year: year + 1 }) : t('dept.tile.expires', { date: fmtDate(`${year}-12-31`, { weekday: false }) })}</em></div>
        <div class="uk-tile ${low.length ? 'warn' : ''}"><span>${t('dept.minStaff')}</span><b>${dept.minStaff || '–'}<small>${dept.minStaff ? t('dept.of', { n: d.members.length }) : ''}</small></b><em>${!dept.minStaff ? t('dept.tile.noMin') : low.length ? t('dept.tile.low', { dates: low.slice(0, 3).map(x => fmtDate(x.date, { year: false })).join(', ') + (low.length > 3 ? ' …' : '') }) : t('dept.tile.ok')}</em></div>`
    );

    // Anträge gibt es nur mit eingeschalteter Genehmigung (oder solange noch welche offen sind)
    const requests = d.requests || [];
    const showRequests = S.approval || requests.length > 0;
    $('#dReqTab', view).hidden = !showRequests;
    $('#dReqN', view).hidden = !requests.length;
    $('#dReqN', view).textContent = String(requests.length || '');
    if (tab === 'requests' && !showRequests) tab = 'quota';
    const carry = Boolean(S.carryover) && d.members.some(m => m.carry > 0);

    for (const b of view.querySelectorAll('#dTabs button')) b.setAttribute('aria-selected', String(b.dataset.t === tab));
    const body = $('#dBody', view);
    if (tab === 'requests') {
      setHTML(
        body,
        html`<div class="uk-card"><div class="uk-card-b flush">${requests.length
          ? requests.map(
              x => html`<div class="rule req">
                <span class="uk-av">${initials(x.firstName, x.lastName)}</span>
                <div class="rule-m"><b>${x.firstName} ${x.lastName}</b><span>${fmtRange(x.start, x.end)}${x.startHalf ? ` · ${t(x.start === x.end ? 'half.pm' : 'half.start')}` : ''}${x.endHalf ? ` · ${t(x.start === x.end ? 'half.am' : 'half.end')}` : ''} · ${tn('unit.vacationDays', x.days)}${x.substitute ? ` · ${t('pop.substitute', { name: x.substitute })}` : ''}</span></div>
                <div class="row-actions"><button class="uk-btn sm primary" data-dec="1" data-id="${x.id}">${icon('check', 14)}${t('req.approve')}</button><button class="uk-btn sm" data-dec="0" data-id="${x.id}">${t('req.reject')}</button></div>
              </div>`
            )
          : html`<div class="uk-empty">${t('req.none')}</div>`}</div></div>`
      );
    } else if (tab === 'quota') {
      setHTML(
        body,
        d.members.length
          ? html`<div class="uk-card"><div class="uk-tscroll"><table class="uk-table"><thead><tr>
              <th>${t('dept.col.employee')}</th><th class="col-hide">${t('dept.col.location')}</th><th class="num">${t('dept.col.entitlement')}</th>${carry ? html`<th class="num">${t('dept.col.carry')}</th>` : ''}<th class="num">${t('quota.takenCap')}</th><th class="num">${t('quota.plannedCap')}</th><th class="num">${t('quota.freeCap')}</th><th class="col-hide">${t('dept.col.split')}</th><th></th>
            </tr></thead><tbody>
            ${d.members.map(
              m => html`<tr>
                <td><div class="who"><span class="uk-av ${m.id === me.id ? 'me' : ''}">${initials(m.firstName, m.lastName)}</span>${m.firstName} ${m.lastName}</div></td>
                <td class="col-hide">${m.location || '–'}</td>
                <td class="num"><button class="ent" data-ent="${m.id}" title="${t('dept.editEntitlement')}">${fmtNum(m.entitlement)}${m.correction ? html` <small>${m.correction > 0 ? '+' : ''}${fmtNum(m.correction)}</small>` : ''}${icon('pen', 13)}</button></td>
                ${carry ? html`<td class="num" title="${m.carryExpired > 0 ? t('dept.carryExpired', { n: fmtNum(m.carryExpired) }) : ''}">${fmtNum(m.carry - m.carryExpired)}</td>` : ''}
                <td class="num">${fmtNum(m.taken)}</td><td class="num">${fmtNum(m.planned)}</td><td class="num"><b>${fmtNum(m.free)}</b></td>
                <td class="col-hide"><div class="mini"><i class="q-tk" data-flex="${m.taken}"></i><i class="q-pl" data-flex="${m.planned}"></i><i class="q-fr" data-flex="${Math.max(m.free, 0.01)}"></i></div></td>
                <td class="num"><button class="uk-btn sm" data-act="newfor" data-p="${m.id}">${icon('plus', 14)}${t('dept.enter')}</button></td>
              </tr>`
            )}</tbody></table></div></div>`
          : html`<div class="uk-card"><div class="uk-empty">${t('dept.noMembers')}</div></div>`
      );
    } else if (tab === 'rules') {
      const period = (x, kind) => html`<div class="rule">
        <span class="rule-ic ${kind === 'block' ? 'red' : 'grn'}">${icon(kind === 'block' ? 'lock' : 'cal', 17)}</span>
        <div class="rule-m"><b>${x.name}</b><span>${fmtRange(x.start, x.end)}</span></div>
        ${x.departmentId == null ? html`<span class="uk-badge">${t('dept.companyWide')}</span>` : ''}
        ${x.editable ? html`<div class="row-actions"><button class="uk-ibtn sm" data-edit="${kind}" data-id="${x.id}" title="${t('action.edit')}">${icon('pen', 15)}</button><button class="uk-ibtn sm" data-del="${kind}" data-id="${x.id}" title="${t('action.delete')}">${icon('trash', 15)}</button></div>` : ''}
      </div>`;
      setHTML(
        body,
        html`<div class="uk-cols"><div class="uk-stack">
            <div class="uk-card"><div class="uk-card-h"><h3>${t('dept.blocks')}</h3><button class="uk-btn sm" data-new="block">${icon('plus', 14)}${t('dept.newBlock')}</button></div>
              <div class="uk-card-b flush">${d.blocks.length ? d.blocks.map(x => period(x, 'block')) : html`<div class="uk-empty">${t('dept.noBlocks')}</div>`}</div></div>
            <div class="uk-card"><div class="uk-card-h"><h3>${t('dept.companyHolidays')}</h3><button class="uk-btn sm" data-new="company">${icon('plus', 14)}${t('dept.newCompany')}</button></div>
              <div class="uk-card-b flush">${d.companyHolidays.length ? d.companyHolidays.map(x => period(x, 'company')) : html`<div class="uk-empty">${t('dept.noCompany')}</div>`}</div></div>
          </div><div class="uk-stack">
            <div class="uk-card"><div class="uk-card-h"><h3>${t('dept.minStaff')}</h3></div><div class="uk-card-b">
              <div class="vis-r"><span>${t('dept.minPresent')}</span><div class="uk-row"><div class="stepper"><button data-min="-1" title="${t('dept.less')}">${icon('minus', 15)}</button><b>${dept.minStaff}</b><button data-min="1" title="${t('dept.more')}">${icon('plus', 15)}</button></div><span class="uk-hint">${t('dept.of', { n: d.members.length })}</span></div></div>
              <p class="uk-hint" data-mt>${t('dept.minHint')}</p>
            </div></div>
          </div></div>`
      );
    } else {
      setHTML(body, html`<div class="uk-card"><div class="uk-card-b flush">${logList(log || [], d.today)}</div></div>`);
    }
  }

  // ---------- Dialoge ----------
  function entitlementDialog(member) {
    const modal = openModal(
      html`<div class="uk-dlg-h"><h2>${t('dept.entitlementTitle', { name: `${member.firstName} ${member.lastName}`, year })}</h2><button class="uk-ibtn" data-close title="${t('action.close')}">${icon('x', 18)}</button></div>
        <form class="uk-dlg-b uk-form" id="entForm">
          <div class="frm">
            <label class="uk-field"><span class="uk-label">${t('dept.entitlementDays')}</span><input class="uk-input" name="days" inputmode="decimal" value="${fmtNum(member.entitlement)}" required></label>
            <label class="uk-field"><span class="uk-label">${t('dept.correction')} <em>${t('dept.correctionHint')}</em></span><input class="uk-input" name="correction" inputmode="decimal" value="${fmtNum(member.correction)}"></label>
            <label class="uk-field wide"><span class="uk-label">${t('dept.note')} <em>${t('dlg.optional')}</em></span><input class="uk-input" name="note" maxlength="300" value="${member.note || ''}"></label>
          </div>
          <p class="uk-hint">${t('dept.entitlementHint', { year })}</p>
          <div class="uk-error" id="entErr"></div>
        </form>
        <div class="uk-dlg-f"><button class="uk-btn" data-close>${t('action.cancel')}</button><button class="uk-btn primary" id="entSave">${t('action.save')}</button></div>`,
      { size: 'md' }
    );
    const form = modal.el.querySelector('#entForm');
    const save = modal.el.querySelector('#entSave');
    const submit = () =>
      busy(save, async () => {
        const num = v => Number(String(v).trim().replace(',', '.') || 0);
        try {
          await api.put(`/users/${member.id}/entitlement`, { year, days: num(form.days.value), correction: num(form.correction.value), note: form.note.value });
          modal.close();
          toast(t('dept.entitlementSaved'));
          dataChanged();
        } catch (err) {
          modal.el.querySelector('#entErr').textContent = errorText(err);
        }
      });
    save.addEventListener('click', submit);
    form.addEventListener('submit', e => {
      e.preventDefault();
      submit();
    });
  }

  function periodDialog(kind, existing = null) {
    const path = kind === 'block' ? '/blocks' : '/company-holidays';
    const scope = existing ? (existing.departmentId == null ? 'all' : 'dept') : 'dept';
    const modal = openModal(
      html`<div class="uk-dlg-h"><h2>${t(`dept.${kind}.${existing ? 'edit' : 'new'}`)}</h2><button class="uk-ibtn" data-close title="${t('action.close')}">${icon('x', 18)}</button></div>
        <form class="uk-dlg-b uk-form" id="perForm">
          <label class="uk-field"><span class="uk-label">${t('dept.periodName')}</span><input class="uk-input" name="name" maxlength="120" required value="${existing?.name || ''}" placeholder="${t(`dept.${kind}.placeholder`)}"></label>
          <div class="frm">
            <label class="uk-field"><span class="uk-label">${t('dept.from')}</span><input class="uk-input" type="date" name="start" required value="${existing?.start || ''}"></label>
            <label class="uk-field"><span class="uk-label">${t('dept.to')}</span><input class="uk-input" type="date" name="end" required value="${existing?.end || ''}"></label>
          </div>
          ${me.isAdmin
            ? html`<label class="uk-field"><span class="uk-label">${t('dept.scope')}</span><select class="uk-select" name="scope"><option value="dept" ${scope === 'dept' ? raw('selected') : ''}>${t('dept.scopeDept', { name: data.department.name })}</option><option value="all" ${scope === 'all' ? raw('selected') : ''}>${t('dept.scopeAll')}</option></select></label>`
            : ''}
          <p class="uk-hint">${t(`dept.${kind}.hint`)}</p>
          <div class="uk-error" id="perErr"></div>
        </form>
        <div class="uk-dlg-f"><button class="uk-btn" data-close>${t('action.cancel')}</button><button class="uk-btn primary" id="perSave">${t('action.save')}</button></div>`,
      { size: 'md' }
    );
    const form = modal.el.querySelector('#perForm');
    const save = modal.el.querySelector('#perSave');
    const submit = () =>
      busy(save, async () => {
        if (!form.reportValidity()) return;
        const body = { name: form.name.value, start: form.start.value, end: form.end.value, departmentId: me.isAdmin && form.scope.value === 'all' ? null : data.department.id };
        try {
          if (existing) await api.patch(`${path}/${existing.id}`, body);
          else await api.post(path, body);
          modal.close();
          toast(t('toast.savedPlain'));
          dataChanged();
        } catch (err) {
          modal.el.querySelector('#perErr').textContent = errorText(err);
        }
      });
    save.addEventListener('click', submit);
    form.addEventListener('submit', e => {
      e.preventDefault();
      submit();
    });
  }

  async function onClick(e) {
    const step = e.target.closest('[data-year]');
    if (step) {
      year += Number(step.dataset.year);
      return load();
    }
    if (e.target.closest('[data-act="thisyear"]')) {
      year = Number(S.today.slice(0, 4));
      return load();
    }
    const tabBtn = e.target.closest('#dTabs button');
    if (tabBtn) {
      tab = tabBtn.dataset.t;
      if (tab === 'log') {
        try {
          await loadLog();
        } catch (err) {
          toast(errorText(err), { error: true });
        }
      }
      return render();
    }
    const dec = e.target.closest('[data-dec]');
    if (dec) {
      try {
        await decideRequest(Number(dec.dataset.id), dec.dataset.dec === '1');
      } catch (err) {
        toast(errorText(err), { error: true });
      }
      return undefined;
    }
    const act = e.target.closest('[data-act="newfor"]');
    if (act) {
      const userId = act.dataset.p ? Number(act.dataset.p) : data.members.find(m => m.id !== me.id)?.id || data.members[0]?.id;
      return userId ? openAbsenceDialog(userId === me.id ? {} : { userId }) : undefined;
    }
    const ent = e.target.closest('[data-ent]');
    if (ent) return entitlementDialog(data.members.find(m => String(m.id) === ent.dataset.ent));
    const create = e.target.closest('[data-new]');
    if (create) return periodDialog(create.dataset.new);
    const list = kind => (kind === 'block' ? data.blocks : data.companyHolidays);
    const edit = e.target.closest('[data-edit]');
    if (edit) return periodDialog(edit.dataset.edit, list(edit.dataset.edit).find(x => String(x.id) === edit.dataset.id));
    const del = e.target.closest('[data-del]');
    if (del) {
      const item = list(del.dataset.del).find(x => String(x.id) === del.dataset.id);
      const ok = await confirmDialog({ title: t('action.delete'), text: t('dept.deletePeriod', { name: item.name, range: fmtRange(item.start, item.end) }), confirmLabel: t('action.delete'), cancelLabel: t('action.cancel'), danger: true });
      if (!ok) return undefined;
      try {
        await api.del(`${del.dataset.del === 'block' ? '/blocks' : '/company-holidays'}/${item.id}`);
        toast(t('toast.deleted'));
        dataChanged();
      } catch (err) {
        toast(errorText(err), { error: true });
      }
      return undefined;
    }
    const min = e.target.closest('[data-min]');
    if (min) {
      const next = Math.max(0, data.department.minStaff + Number(min.dataset.min));
      if (next === data.department.minStaff) return undefined;
      try {
        await api.put(`/departments/${deptId}/min-staff`, { minStaff: next });
        dataChanged();
      } catch (err) {
        toast(errorText(err), { error: true });
      }
    }
    return undefined;
  }
  function onChange(e) {
    if (e.target.id !== 'dSelect') return;
    deptId = Number(e.target.value);
    history.replaceState(null, '', `/abteilung/${deptId}`);
    load();
  }
  const onChanged = () => load();
  view.addEventListener('click', onClick);
  view.addEventListener('change', onChange);
  document.addEventListener('uk:changed', onChanged);

  await load();

  return () => {
    seq++;
    view.removeEventListener('click', onClick);
    view.removeEventListener('change', onChange);
    document.removeEventListener('uk:changed', onChanged);
  };
}
