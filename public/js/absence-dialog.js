// Dialog „Abwesenheit eintragen“ (neu anlegen, ändern, stornieren).
import { api, errorText } from './api.js';
import { addMonths, daysInMonth, fmtDate, fmtDay, fmtNum, fmtRange, isWeekend, monthName, monthStart, t, tn, weekday, weekdayLabel } from './i18n.js';
import { S, dataChanged, deptName } from './state.js';
import { busy, confirmDialog, debounce, fullName, html, icon, openModal, pressOnly, raw, setHTML, toast } from './ui.js';

// 'absent' ist die neutrale Art ohne Grund (ungeplant abwesend)
export const TYPES = ['vacation', 'homeoffice', 'business_trip', 'absent', 'special_leave', 'overtime'];
/** Farbklasse je Art (siehe Gestaltung: t-U, t-H, …). 'busy' = Grund nicht freigegeben; sieht aus wie die neutrale Art 'absent'. */
export const TYPE_CLASS = { vacation: 'U', homeoffice: 'H', business_trip: 'D', absent: 'X', special_leave: 'S', overtime: 'G', busy: 'X', company: 'U' };
export const VIS = ['type', 'busy'];

let peopleCache = null;
export async function loadPeople(force = false) {
  if (!force && peopleCache && Date.now() - peopleCache.at < 60000) return peopleCache.people;
  const { people } = await api.get('/people');
  peopleCache = { at: Date.now(), people };
  return people;
}
document.addEventListener('uk:changed', () => {
  peopleCache = null;
});

const holidayCache = new Map();
export async function holidaysOfYear(year) {
  if (!holidayCache.has(year)) holidayCache.set(year, api.get(`/holidays?year=${year}`).then(r => r.holidays));
  return holidayCache.get(year);
}

/** Eintrag ist für mindestens eine Gruppe (Abteilung oder übrige Firma) privat. */
export const isPrivate = x => x.visDept !== 'type' || x.visCompany !== 'type';
/** Vorschau der Sichtbarkeit: so erscheint ein Eintrag der Art `type` – öffentlich ('type') oder privat ('busy'). */
export function visPreview(level, type = 'vacation') {
  if (level === 'type') return html`<div class="vp t-${TYPE_CLASS[type]}">${t(`type.${type}`)}</div>`;
  return html`<div class="vp t-X">${t('type.busy')}</div>`;
}

export const visButtons = current =>
  VIS.map(v => html`<button type="button" data-v="${v}" aria-pressed="${String(v === current)}">${t(`vis.opt.${v}`)}</button>`);

/**
 * Entscheidet über einen Urlaubsantrag. Beim Ablehnen fragt ein kleiner Dialog nach einer Begründung.
 * Liefert true, wenn entschieden wurde.
 */
export async function decideRequest(id, approve) {
  if (approve) {
    await api.post(`/absences/${id}/decision`, { approve: true });
    toast(t('toast.approved'));
    dataChanged();
    return true;
  }
  return new Promise(resolve => {
    let done = false;
    const modal = openModal(
      html`<div class="uk-dlg-h"><h2>${t('req.rejectTitle')}</h2><button class="uk-ibtn" data-close title="${t('action.close')}">${icon('x', 18)}</button></div>
        <form class="uk-dlg-b uk-form" id="rejForm">
          <label class="uk-field"><span class="uk-label">${t('req.reason')} <em>${t('dlg.optional')}</em></span><input class="uk-input" name="note" maxlength="300" autocomplete="off" placeholder="${t('req.reasonPlaceholder')}"></label>
          <p class="uk-hint">${t('req.rejectHint')}</p>
          <div class="uk-error" id="rejErr"></div>
        </form>
        <div class="uk-dlg-f"><button class="uk-btn" data-close>${t('action.cancel')}</button><button class="uk-btn danger" id="rejSave">${t('req.reject')}</button></div>`,
      { size: 'sm', onClose: () => resolve(done) }
    );
    const form = modal.el.querySelector('#rejForm');
    const save = modal.el.querySelector('#rejSave');
    const submit = () =>
      busy(save, async () => {
        try {
          await api.post(`/absences/${id}/decision`, { approve: false, note: form.note.value.trim() });
          done = true;
          modal.close();
          toast(t('toast.rejected'));
          dataChanged();
        } catch (err) {
          modal.el.querySelector('#rejErr').textContent = errorText(err);
        }
      });
    save.addEventListener('click', submit);
    form.addEventListener('submit', e => {
      e.preventDefault();
      submit();
    });
  });
}

/** Felder eines vorhandenen Eintrags, wie der Dialog sie zum Ändern braucht. */
export const editArgsOf = a => ({
  absence: { id: a.id, userId: a.userId, type: a.type, start: a.start, end: a.end, startHalf: a.startHalf, endHalf: a.endHalf, substituteId: a.substituteId, visDept: a.visDept, visCompany: a.visCompany, sick: Boolean(a.sick), note: a.note || '', status: a.status || 'approved', decisionNote: a.decisionNote || '' }
});

/**
 * Öffnet den Dialog.
 *   opts.absence  vorhandener Eintrag zum Ändern ({ id, userId, type, start, end, startHalf, endHalf, substituteId, visDept, visCompany })
 *   opts.userId   für wen ein neuer Eintrag gedacht ist (Standard: ich)
 *   opts.start    vorgewählter Tag
 */
export async function openAbsenceDialog(opts = {}) {
  let people;
  try {
    people = await loadPeople();
  } catch (err) {
    toast(errorText(err), { error: true });
    return;
  }
  const byId = new Map(people.map(p => [p.id, p]));
  const edit = opts.absence || null;
  const me = S.me;
  const defaultsOf = userId => {
    const p = byId.get(userId);
    return userId === me.id ? { visDept: me.visDept, visCompany: me.visCompany } : { visDept: p?.visDept || 'type', visCompany: p?.visCompany || 'busy' };
  };
  const d = edit
    ? { ...edit }
    : { userId: opts.userId || me.id, type: 'vacation', start: opts.start || null, end: opts.end || opts.start || null, startHalf: false, endHalf: false, substituteId: null, ...defaultsOf(opts.userId || me.id) };
  // Private Angaben (nur für einen selbst sichtbar): nur am eigenen Eintrag und nur, wenn der Haupt-Admin sie freigegeben hat.
  // Notiz bei jeder Art, Krank-Markierung nur bei „abwesend“.
  const canNote = () => Boolean(S.sickMark) && d.userId === me.id;
  const canMark = () => canNote() && d.type === 'absent';
  // Nach dem ersten Klick im Kalender wartet die Auswahl auf den letzten Tag.
  let pickingEnd = Boolean(!edit && opts.start && !opts.end);
  let month = monthStart(d.start || S.today);
  let preview = null;
  let previewSeq = 0;
  let saveError = '';

  const candidates = people.filter(p => p.id === me.id || p.managed);
  const target = () => byId.get(d.userId) || { id: d.userId, firstName: '', lastName: '', departmentId: null, locationId: null };

  const modal = openModal(
    html`<div class="uk-dlg-h"><h2>${t(edit ? 'dlg.editTitle' : 'dlg.newTitle')}</h2><button class="uk-ibtn" data-close title="${t('action.close')}">${icon('x', 18)}</button></div>
      <div class="uk-dlg-b" id="adBody"></div>
      <div class="uk-dlg-f">
        ${edit ? html`<button class="uk-btn danger" id="adCancel">${icon('trash', 15)}${t('dlg.cancelEntry')}</button><span class="uk-spacer"></span>` : ''}
        <button class="uk-btn" data-close>${t('action.cancel')}</button>
        <button class="uk-btn primary" id="adSave">${t(edit ? 'action.save' : 'dlg.submit')}</button>
      </div>`,
    {}
  );
  const body = modal.el.querySelector('#adBody');
  const saveBtn = modal.el.querySelector('#adSave');

  async function render() {
    const tgt = target();
    const year = Number(month.slice(0, 4));
    let holidays = {};
    try {
      holidays = (await holidaysOfYear(year))[tgt.locationId || 0] || {};
    } catch {
      /* ohne Feiertagsmarkierung weiter */
    }
    const m = Number(month.slice(5, 7));
    const offset = (weekday(month) + 6) % 7;
    const end = d.end || d.start;
    const days = [];
    for (let day = 1; day <= daysInMonth(year, m); day++) {
      const iso = `${month.slice(0, 8)}${String(day).padStart(2, '0')}`;
      const cls = ['pk-d'];
      if (isWeekend(iso)) cls.push('we');
      if (holidays[iso]) cls.push('hol');
      if (iso === S.today) cls.push('td');
      if (d.start && iso === d.start) cls.push('s');
      if (end && iso === end) cls.push('e');
      if (d.start && end && iso > d.start && iso < end) cls.push('in');
      days.push(html`<button type="button" class="${cls.join(' ')}" data-d="${iso}" title="${holidays[iso] ? t(`holiday.${holidays[iso]}`) : ''}">${day}</button>`);
    }
    const single = d.start && d.start === end;
    const seg = (name, options, current) =>
      html`<div class="uk-seg" data-half="${name}">${options.map(([v, label]) => html`<button type="button" data-v="${v}" aria-pressed="${String(String(v) === String(current))}">${label}</button>`)}</div>`;
    const subs = people.filter(p => p.id !== tgt.id && tgt.departmentId != null && p.departmentId === tgt.departmentId);
    const dept = deptName(tgt.departmentId);

    setHTML(
      body,
      html`
        ${candidates.length > 1 && !edit
          ? html`<div class="uk-field"><span class="uk-label">${t('dlg.forWhom')}</span>
              <select class="uk-select" id="adFor">${candidates.map(p => html`<option value="${p.id}" ${p.id === d.userId ? raw('selected') : ''}>${fullName(p)}${p.id === me.id ? ` (${t('dlg.me')})` : ''}</option>`)}</select></div>`
          : ''}
        ${edit && d.userId !== me.id ? html`<div class="uk-note info">${icon('user', 16)}<div>${t('dlg.entryOf', { name: fullName(tgt) })}</div></div>` : ''}
        ${edit?.status === 'pending'
          ? tgt.managed
            ? html`<div class="uk-note warn req-n">${icon('clock', 16)}<div><b>${t('req.pendingLead')}</b><div class="uk-row"><button type="button" class="uk-btn sm primary" data-dec="1">${icon('check', 14)}${t('req.approve')}</button><button type="button" class="uk-btn sm" data-dec="0">${t('req.reject')}</button></div></div></div>`
            : html`<div class="uk-note warn">${icon('clock', 16)}<div>${t('req.pendingOwn')}</div></div>`
          : ''}
        ${edit?.status === 'rejected' ? html`<div class="uk-note danger">${icon('warn', 16)}<div><b>${t('req.rejectedNote')}</b>${edit.decisionNote ? ` ${t('req.reasonLine', { note: edit.decisionNote })}` : ''} ${t('req.rejectedHint')}</div></div>` : ''}
        <div class="uk-field"><span class="uk-label">${t('dlg.type')}</span>
          <div class="uk-types" id="adTypes">${TYPES.map(k => html`<button type="button" class="uk-type t-${TYPE_CLASS[k]}" data-t="${k}" aria-pressed="${String(k === d.type)}" title="${t(`type.${k}`)}"><i></i><span class="tf">${t(`type.${k}`)}</span><span class="ts">${t(`type.short.${k}`)}</span></button>`)}</div>
        </div>
        <div class="dl2">
          <div class="uk-field"><span class="uk-label">${t('dlg.period')} <em>${t('dlg.periodHint')}</em></span>
            <div class="pk">
              <div class="pk-h"><button type="button" class="uk-ibtn sm" data-pk="-1" title="${t('cal.prev')}">${icon('left', 15)}</button><b>${monthName(m)} ${year}</b><button type="button" class="uk-ibtn sm" data-pk="1" title="${t('cal.next')}">${icon('right', 15)}</button></div>
              <div class="pk-g">${[1, 2, 3, 4, 5, 6, 0].map(w => html`<span class="pk-w">${weekdayLabel(w)}</span>`)}${Array.from({ length: offset }, () => html`<span></span>`)}${days}</div>
            </div>
          </div>
          <div class="dl-r">
            <div class="uk-field"><span class="uk-label">${t('dlg.selected')}</span><div class="dl-range">${d.start ? fmtRange(d.start, end) : t('dlg.nothingSelected')}</div></div>
            <div class="dl-half">${!d.start
              ? ''
              : single
                ? html`<div><span>${t('dlg.duration')}</span>${seg('one', [['full', t('dlg.fullDay')], ['am', t('dlg.morning')], ['pm', t('dlg.afternoon')]], d.startHalf ? 'pm' : d.endHalf ? 'am' : 'full')}</div>`
                : html`<div><span>${t('dlg.firstDay')}</span>${seg('a', [['0', t('dlg.fullDay')], ['1', t('dlg.fromNoon')]], d.startHalf ? '1' : '0')}</div>
                    <div><span>${t('dlg.lastDay')}</span>${seg('b', [['0', t('dlg.fullDay')], ['1', t('dlg.untilNoon')]], d.endHalf ? '1' : '0')}</div>`}</div>
            <div class="calc" id="adCalc" ${d.start ? '' : raw('hidden')}></div>
            <div class="dl-warn" id="adWarn"></div>
          </div>
        </div>
        <div class="uk-field"><span class="uk-label">${t('dlg.substitute')} <em>${t('dlg.optional')}</em></span>
          <select class="uk-select" id="adSub" ${subs.length ? '' : raw('disabled')}>
            <option value="">${t(subs.length ? 'dlg.noSubstitute' : 'dlg.noColleagues')}</option>
            ${subs.map(p => html`<option value="${p.id}" ${p.id === d.substituteId ? raw('selected') : ''}>${fullName(p)}</option>`)}
          </select>
        </div>
        ${d.type === 'absent'
          ? html`<div class="uk-field"><span class="uk-label">${t('dlg.visibility')}</span><div class="uk-note info">${icon('eyeoff', 16)}<div>${t('vis.absentHint')}</div></div></div>`
          : ''}
        ${canNote()
          ? html`<div class="uk-field"><span class="uk-label">${icon('lock', 12)} ${t('dlg.private')} <em>${t('dlg.privateHint')}</em></span>
              <input class="uk-input" id="adNote" maxlength="200" autocomplete="off" placeholder="${t('dlg.notePlaceholder')}" value="${d.note || ''}">
              ${canMark() ? html`<label class="uk-check mark"><input type="checkbox" id="adSick" ${d.sick ? raw('checked') : ''}><span><b>${t('dlg.markSick')}</b><span class="sub">${t('dlg.markSickHint')}</span></span></label>` : ''}
            </div>`
          : ''}
        <div class="uk-field" ${d.type === 'absent' ? raw('hidden') : ''}><span class="uk-label">${t('dlg.visibility')} <em>${t('dlg.visibilityHint')}</em></span>
          <div class="vis">
            <div class="vis-r"><span>${d.userId === me.id && me.groupName ? t('vis.deptGroup', { group: me.groupName }) : t('vis.dept')}</span><div class="uk-seg" data-vis="visDept">${visButtons(d.visDept)}</div></div>
            <div class="vis-r"><span>${t('vis.company')}</span><div class="uk-seg" data-vis="visCompany">${visButtons(d.visCompany)}</div></div>
          </div>
          <div class="vis-pv">
            <b>${t('vis.preview')}</b>
            <span>${t('vis.preSelf')}</span><div>${visPreview('type', d.type)}</div>
            <span>${dept ? t('vis.preDept', { department: dept }) : t('vis.preDeptNone')}</span><div id="adPreDept">${visPreview(d.visDept, d.type)}</div>
            <span>${t('vis.preCompany')}</span><div id="adPreCompany">${visPreview(d.visCompany, d.type)}</div>
          </div>
        </div>`
    );
    renderPreview();
  }

  function renderPreview() {
    const calc = body.querySelector('#adCalc');
    const warn = body.querySelector('#adWarn');
    if (!calc || !warn) return;
    const notes = [];
    if (saveError) notes.push(html`<div class="uk-note danger">${icon('warn', 16)}<div>${saveError}</div></div>`);
    let blocked = false;
    if (preview && d.start) {
      const c = preview.counts;
      const isVacation = d.type === 'vacation';
      const eq = [html`<span>${tn('calc.calendar', c.calendar)}</span>`];
      if (c.weekend) eq.push(html`<span>− ${tn('calc.weekend', c.weekend)}</span>`);
      if (c.holidays.length) eq.push(html`<span title="${c.holidays.map(h => `${t(`holiday.${h.key}`)}, ${fmtDay(h.date)}`).join(' · ')}">− ${tn('calc.holiday', c.holidays.length)}</span>`);
      if (c.companyHoliday) eq.push(html`<span title="${t('calc.companyHint')}">− ${tn('calc.company', c.companyHoliday)}</span>`);
      if (c.half) eq.push(html`<span>− ${tn('calc.half', c.half)}</span>`);
      let side = t('calc.notCounted');
      if (isVacation && preview.quota.length === 1) side = t('calc.restAfter', { n: fmtNum(preview.quota[0].after), year: preview.quota[0].year });
      else if (isVacation && preview.quota.length > 1) side = preview.quota.map(q => `${q.year}: ${fmtNum(q.after)}`).join(' · ') + ` ${t('calc.restAfterShort')}`;
      else if (isVacation) side = '';
      setHTML(calc, html`<div class="calc-eq">${eq}</div><div class="calc-res"><b>${tn(isVacation ? 'calc.vacationDays' : 'calc.workDays', c.counted)}</b><em>${side}</em></div>`);

      const e = preview.error;
      if (e?.code === 'overlap') {
        blocked = true;
        notes.push(html`<div class="uk-note danger">${icon('warn', 16)}<div>${t('warn.overlap', { type: t(`type.${e.details.type}`), range: fmtRange(e.details.start, e.details.end) })}</div></div>`);
      }
      for (const w of preview.warnings) {
        if (w.code === 'block') {
          blocked = blocked || w.blocking;
          notes.push(html`<div class="uk-note danger">${icon('lock', 16)}<div><b>${t('warn.block', { name: w.name })}</b> ${t('warn.blockRange', { range: fmtRange(w.start, w.end) })} ${t(w.blocking ? 'warn.blockEmployee' : 'warn.blockOverride')}</div></div>`);
        } else if (w.code === 'quota') {
          blocked = blocked || w.blocking;
          notes.push(html`<div class="uk-note danger">${icon('warn', 16)}<div><b>${t('warn.quota', { year: w.year })}</b> ${tn('warn.quotaMissing', w.missing)}</div></div>`);
        } else if (w.code === 'staffing') {
          const when = w.dates.length === 1 ? t('warn.staffingOne', { date: fmtDate(w.dates[0], { year: false }) }) : t('warn.staffingMany', { n: w.dates.length, range: `${fmtDate(w.dates[0], { year: false })} – ${fmtDate(w.dates[w.dates.length - 1], { year: false })}` });
          notes.push(html`<div class="uk-note warn">${icon('warn', 16)}<div><b>${t('warn.staffing')}</b> ${when} ${t('warn.staffingCount', { present: fmtNum(w.present), min: w.min, department: w.department })}</div></div>`);
        }
      }
    } else {
      calc.replaceChildren();
    }
    // Mit eingeschalteter Genehmigung: Der Eintrag gilt erst nach der Entscheidung der Teamleitung
    const request = Boolean(preview && d.start && preview.status === 'pending' && !blocked);
    if (request && edit?.status !== 'pending') notes.push(html`<div class="uk-note info">${icon('clock', 16)}<div>${t(edit ? 'req.needsApprovalEdit' : 'req.needsApproval')}</div></div>`);
    setHTML(warn, notes);
    saveBtn.disabled = !d.start || blocked;
    saveBtn.textContent = blocked ? t('dlg.notPossible') : t(edit ? 'action.save' : request ? 'req.submit' : 'dlg.submit');
  }

  const payload = () => ({
    ...(edit ? { id: edit.id } : { userId: d.userId }),
    start: d.start,
    end: d.end || d.start,
    startHalf: d.startHalf,
    endHalf: d.endHalf,
    substituteId: d.substituteId,
    type: d.type,
    visDept: d.visDept,
    visCompany: d.visCompany,
    ...(canNote() ? { note: (d.note || '').trim() } : {}),
    ...(canMark() ? { sick: Boolean(d.sick) } : {})
  });

  const refreshPreview = debounce(async () => {
    if (!d.start) return;
    const seq = ++previewSeq;
    try {
      const result = await api.post('/absences/preview', payload());
      if (seq !== previewSeq) return;
      preview = result;
    } catch (err) {
      if (seq !== previewSeq) return;
      preview = null;
      saveError = errorText(err);
    }
    renderPreview();
  }, 120);

  const changed = () => {
    saveError = '';
    render();
    refreshPreview();
  };

  body.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.dec) {
      decideRequest(edit.id, b.dataset.dec === '1')
        .then(done => done && modal.close())
        .catch(err => {
          saveError = errorText(err);
          renderPreview();
        });
      return;
    }
    if (b.dataset.t) {
      d.type = b.dataset.t;
      return changed();
    }
    if (b.dataset.pk) {
      month = addMonths(month, Number(b.dataset.pk));
      return render();
    }
    if (b.dataset.d) {
      const iso = b.dataset.d;
      if (!d.start || !pickingEnd) {
        d.start = iso;
        d.end = iso;
        pickingEnd = true;
      } else {
        if (iso < d.start) {
          d.end = d.start;
          d.start = iso;
        } else {
          d.end = iso;
        }
        pickingEnd = false;
      }
      d.startHalf = false;
      d.endHalf = false;
      return changed();
    }
    const half = b.closest('[data-half]');
    if (half) {
      const v = b.dataset.v;
      if (half.dataset.half === 'one') {
        d.startHalf = v === 'pm';
        d.endHalf = v === 'am';
      } else if (half.dataset.half === 'a') d.startHalf = v === '1';
      else d.endHalf = v === '1';
      return changed();
    }
    const vis = b.closest('[data-vis]');
    if (vis) {
      d[vis.dataset.vis] = b.dataset.v;
      pressOnly(vis, b.dataset.v);
      setHTML(body.querySelector(vis.dataset.vis === 'visDept' ? '#adPreDept' : '#adPreCompany'), visPreview(b.dataset.v, d.type));
    }
  });
  body.addEventListener('input', e => {
    if (e.target.id === 'adNote') d.note = e.target.value;
  });
  body.addEventListener('change', e => {
    if (e.target.id === 'adFor') {
      d.userId = Number(e.target.value);
      d.substituteId = null;
      Object.assign(d, defaultsOf(d.userId));
      changed();
    } else if (e.target.id === 'adSick') {
      d.sick = e.target.checked;
    } else if (e.target.id === 'adSub') {
      d.substituteId = e.target.value ? Number(e.target.value) : null;
    }
  });

  saveBtn.addEventListener('click', () =>
    busy(saveBtn, async () => {
      if (!d.start) return;
      try {
        const { id, userId, ...fields } = payload();
        const res = edit ? await api.patch(`/absences/${edit.id}`, fields) : await api.post('/absences', { userId, ...fields });
        const who = d.userId === me.id ? '' : ` ${t('toast.for', { name: fullName(target()) })}`;
        const requested = res.absence.status === 'pending' && edit?.status !== 'pending';
        let text = `${t(requested ? 'toast.requested' : edit ? 'toast.saved' : 'toast.created', { type: t(`type.${d.type}`) })}${who} · ${fmtRange(d.start, d.end || d.start)}`;
        if (d.type === 'vacation' && res.quota.length) text += ` · ${t('toast.rest', { n: fmtNum(res.quota[res.quota.length - 1].after) })}`;
        modal.close();
        toast(text);
        dataChanged();
      } catch (err) {
        saveError = errorText(err);
        renderPreview();
        refreshPreview();
      }
    })
  );

  modal.el.querySelector('#adCancel')?.addEventListener('click', async e => {
    const ok = await confirmDialog({ title: t('dlg.cancelTitle'), text: t('dlg.cancelText', { type: t(`type.${edit.type}`), range: fmtRange(edit.start, edit.end) }), confirmLabel: t('dlg.cancelEntry'), cancelLabel: t('action.back'), danger: true });
    if (!ok) return;
    await busy(e.target.closest('button'), async () => {
      try {
        await api.del(`/absences/${edit.id}`);
        modal.close();
        toast(t('toast.cancelled', { type: t(`type.${edit.type}`) }));
        dataChanged();
      } catch (err) {
        saveError = errorText(err);
        renderPreview();
      }
    });
  });

  await render();
  refreshPreview();
}
