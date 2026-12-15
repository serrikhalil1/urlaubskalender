// „Mein Urlaub“: Kontingent, Jahresübersicht, nächste Abwesenheiten, Kalender-Abo.
import { TYPE_CLASS, editArgsOf, openAbsenceDialog } from '../absence-dialog.js';
import { api, errorText } from '../api.js';
import { daysInMonth, fmtDate, fmtNum, fmtRange, isWeekend, monthName, monthShort, t, tn, weekday, weekdayLabel } from '../i18n.js';
import { S, dataChanged, deptName } from '../state.js';
import { $, busy, copyText, html, icon, openModal, setHTML, toast } from '../ui.js';

const OTHER_TYPES = ['homeoffice', 'business_trip', 'absent', 'overtime', 'special_leave'];

export async function mount(view) {
  const me = S.me;
  let year = Number(S.today.slice(0, 4));
  let data = null;
  let seq = 0;

  const loc = S.locations.find(l => l.id === me.locationId);
  const where = [`${me.firstName} ${me.lastName}`, deptName(me.departmentId), loc ? t('mine.location', { name: loc.name, state: S.states[loc.state] || loc.state }) : null].filter(Boolean).join(' · ');

  setHTML(
    view,
    html`<div class="uk-scroll"><div class="uk-page wide">
      <div class="pg-head">
        <div class="cal-head">
          <div class="cal-title">
            <button class="uk-ibtn b" data-year="-1" title="${t('mine.prevYear')}">${icon('left', 16)}</button>
            <button class="uk-ibtn b" data-year="1" title="${t('mine.nextYear')}">${icon('right', 16)}</button>
            <h1><span>${t('nav.mine')}</span><span class="h-year" id="mYear"></span></h1>
            <button class="uk-btn sm" data-act="thisyear">${t('cal.today')}</button>
          </div>
        </div>
        <p class="uk-sub">${where}</p>
      </div>
      <div class="mine-g">
        <div class="uk-stack">
          <div class="uk-card m-quota"><div class="uk-card-b" id="quota"></div></div>
          <div class="uk-card m-year">
            <div class="uk-card-h"><h3 id="yrTitle"></h3><span class="uk-hint m-tip">${t('mine.yearTip')}</span></div>
            <div class="uk-card-b"><div class="yrb" id="yr"></div>
              <div class="uk-lgs">${['vacation', 'homeoffice', 'business_trip', 'absent', 'special_leave', 'overtime'].map(k => html`<span class="uk-lg t-${TYPE_CLASS[k]}"><i></i>${t(`type.${k}`)}</span>`)}<span class="uk-lg t-U"><i class="lgbf"></i>${t('type.company')}</span><span class="uk-lg"><i class="lghol"></i>${t('cal.holiday')}</span></div>
            </div>
          </div>
        </div>
        <div class="uk-stack">
          <div class="uk-card m-upc"><div class="uk-card-h"><h3 id="upcTitle"></h3></div><div class="uk-card-b flush" id="upc"></div></div>
          <div class="uk-card m-stats">
            <div class="uk-card-h"><h3 id="statsTitle"></h3><span class="uk-priv">${icon('lock', 12)}${t('mine.private')}</span></div>
            <div class="uk-card-b"><div class="st-g" id="stats"></div></div>
          </div>
          <div class="uk-card m-ical">
            <div class="uk-card-h"><h3>${t('ical.title')}</h3></div>
            <div class="uk-card-b"><p class="uk-hint">${t('ical.hint')}</p>
              <div class="uk-copy"><input class="uk-input" readonly value="${me.icalUrl}" aria-label="${t('ical.url')}"><button class="uk-btn" data-act="copy">${icon('copy', 15)}${t('action.copy')}</button></div></div>
          </div>
        </div>
      </div>
    </div></div>`
  );

  async function load() {
    const current = ++seq;
    try {
      const result = await api.get(`/me/overview?year=${year}`);
      if (current !== seq) return;
      data = result;
      S.today = result.today;
      render();
    } catch (err) {
      if (current !== seq) return;
      setHTML($('#quota', view), html`<div class="uk-empty">${errorText(err)}</div>`);
    }
  }

  function render() {
    const q = data.quota;
    const today = data.today;
    const thisYear = Number(today.slice(0, 4));
    $('#mYear', view).textContent = String(year);
    $('#yrTitle', view).textContent = t('mine.yearOverview', { year });
    $('#statsTitle', view).textContent = t('mine.otherAbsences', { year });
    $('#upcTitle', view).textContent = year === thisYear ? t('mine.upcoming') : t('mine.entriesOf', { year });

    // ----- Kontingent -----
    const free = Math.max(q.free, 0);
    let note = '';
    // Mit Übertrag geht der Rest ins Folgejahr, sonst verfällt er am Jahresende
    const co = S.carryover && year >= S.carryover.firstYear ? S.carryover : null;
    if (year >= thisYear && q.free > 0) {
      const fate = !co
        ? t('mine.expires', { date: fmtDate(`${year}-12-31`, { weekday: false }) })
        : co.maxDays == null
          ? t('mine.carries', { year: year + 1 })
          : t('mine.carriesMax', { year: year + 1, n: fmtNum(co.maxDays) });
      note = html`<div class="uk-note ${co ? 'info' : 'warn'}">${icon('info', 16)}<div><b>${tn('mine.unplanned', q.free)}</b> ${fate}</div></div>`;
    } else if (q.free < 0) {
      note = html`<div class="uk-note danger">${icon('warn', 16)}<div><b>${tn('mine.overdrawn', -q.free)}</b></div></div>`;
    }
    setHTML(
      $('#quota', view),
      html`<div class="q-top">
          <div><div class="q-cap">${t('mine.quotaCaption', { year })}</div><div class="q-num">${fmtNum(q.free)}<span>${tn('mine.ofDays', q.total)}</span>${S.selfEntitlement && year >= thisYear ? html`<button class="q-edit" data-act="entitlement" title="${t('mine.editEntitlement')}" aria-label="${t('mine.editEntitlement')}">${icon('pen', 13)}</button>` : ''}</div></div>
          <div class="q-fig">
            <div><b>${fmtNum(q.taken)}</b><span><i class="q-tk"></i>${t('quota.taken')}</span></div>
            <div><b>${fmtNum(q.planned)}</b><span><i class="q-pl"></i>${t('quota.planned')}</span></div>
            <div><b>${fmtNum(q.free)}</b><span><i class="q-fr"></i>${t('quota.free')}</span></div>
          </div>
        </div>
        <div class="q-bar"><i class="q-tk" data-flex="${q.taken}"></i><i class="q-pl" data-flex="${q.planned}"></i><i class="q-fr" data-flex="${free}"></i></div>
        ${q.correction ? html`<p class="uk-hint">${t('mine.correction', { days: fmtNum(q.entitlement), correction: (q.correction > 0 ? '+' : '') + fmtNum(q.correction) })}${q.note ? ` (${q.note})` : ''}</p>` : ''}
        ${q.carry > 0
          ? html`<p class="uk-hint">${t('mine.carry', { n: fmtNum(q.carry), year: year - 1 })}${q.carryExpired > 0
              ? ` ${t('mine.carryExpired', { n: fmtNum(q.carryExpired), date: fmtDate(q.carryUntil, { weekday: false }) })}`
              : q.carryUntil && q.carryLeft > 0
                ? ` ${t('mine.carryLeft', { n: fmtNum(q.carryLeft), date: fmtDate(q.carryUntil, { weekday: false }) })}`
                : ''}</p>`
          : ''}
        ${note}`
    );

    // ----- Einträge (ab heute bzw. alle des gewählten Jahres) -----
    const entries = [
      ...data.absences.map(a => ({ ...a, kind: 'absence' })),
      ...(data.rejected || []).map(a => ({ ...a, kind: 'absence' })),
      ...data.companyHolidays.filter(c => c.days > 0).map(c => ({ ...c, kind: 'company', type: 'company' }))
    ]
      .filter(e => (year === thisYear ? e.end >= today : true))
      .sort((a, b) => (a.start < b.start ? -1 : 1));
    setHTML(
      $('#upc', view),
      entries.length
        ? entries.map(e => {
            const company = e.kind === 'company';
            const days = e.type === 'vacation' || company ? tn('unit.vacationDays', company ? e.days : e.days) : tn('unit.days', e.days);
            const half = e.startHalf ? ` · ${t(e.start === e.end ? 'half.pm' : 'half.start')}` : e.endHalf ? ` · ${t(e.start === e.end ? 'half.am' : 'half.end')}` : '';
            const sub = company ? t('mine.forEveryone') : `${e.type === 'absent' ? t('mine.noReason') : t('mine.visLine', { dept: t(`vis.sees.${e.visDept}`), company: t(`vis.sees.${e.visCompany}`) })}${e.substitute ? ` · ${t('pop.substitute', { name: e.substitute })}` : ''}${e.sick ? ` · ${t('mine.markedSick')}` : ''}`;
            return html`<div class="upc-i ${company ? '' : 'click'}" ${company ? '' : html`data-a="${e.id}"`}>
              <div class="upc-d"><b>${Number(e.start.slice(8))}</b><span>${monthShort(Number(e.start.slice(5, 7)))}</span></div>
              <div class="upc-m"><div class="upc-t"><span class="uk-tag t-${TYPE_CLASS[e.type]}">${company ? e.name : t(`type.${e.type}`)}</span>${fmtRange(e.start, e.end)}${e.status === 'pending' ? html`<span class="uk-badge warn">${t('req.pending')}</span>` : e.status === 'rejected' ? html`<span class="uk-badge bad">${t('req.rejected')}</span>` : ''}</div>${e.status === 'rejected' && e.decisionNote ? html`<div class="upc-s">${t('req.reasonLine', { note: e.decisionNote })}</div>` : ''}<div class="upc-s">${days}${half} · ${sub}</div>${e.note ? html`<div class="upc-n">${icon('lock', 12)}<span>${e.note}</span></div>` : ''}</div>
              ${company ? '' : html`<button class="uk-ibtn sm" title="${t('action.edit')}">${icon('pen', 15)}</button>`}
            </div>`;
          })
        : html`<div class="uk-empty">${t('mine.noEntries')}</div>`
    );

    // ----- Jahresübersicht -----
    const months = [];
    for (let m = 1; m <= 12; m++) {
      const first = `${year}-${String(m).padStart(2, '0')}-01`;
      const cells = [1, 2, 3, 4, 5, 6, 0].map(w => html`<b>${weekdayLabel(w)}</b>`);
      for (let n = (weekday(first) + 6) % 7; n > 0; n--) cells.push(html`<i class="e"></i>`);
      for (let day = 1; day <= daysInMonth(year, m); day++) {
        const iso = `${first.slice(0, 8)}${String(day).padStart(2, '0')}`;
        const cls = [];
        let click = false;
        let tip = fmtDate(iso, { year: false });
        const a = data.absences.find(x => iso >= x.start && iso <= x.end);
        if (isWeekend(iso) || data.holidays[iso]) {
          cls.push(isWeekend(iso) ? 'we' : 'hol');
          if (data.holidays[iso]) tip += ` · ${t(`holiday.${data.holidays[iso]}`)}`;
          // arbeitsfreie Tage innerhalb einer Abwesenheit: gleicher Farbton, damit der Zeitraum zusammenhängt
          if (a) cls.push('in', `t-${TYPE_CLASS[a.type]}`);
          click = Boolean(a);
        } else if (a) {
          click = true;
          cls.push('a', `t-${TYPE_CLASS[a.type]}`);
          if (a.status === 'pending') cls.push('pend');
          if ((a.startHalf && iso === a.start) || (a.endHalf && iso === a.end)) cls.push('half');
          tip += ` · ${t(`type.${a.type}`)}${a.status === 'pending' ? ` (${t('req.pending')})` : ''}${a.note ? ` · ${a.note}` : ''}`;
        } else {
          const c = data.companyHolidays.find(x => iso >= x.start && iso <= x.end);
          if (c) {
            cls.push('bf');
            tip += ` · ${c.name}`;
          } else click = true;
        }
        if (click) cls.push('ck');
        if (iso === today) cls.push('td');
        cells.push(html`<i class="${cls.join(' ')}" title="${tip}" ${click ? html`data-d="${iso}"` : ''}>${day}</i>`);
      }
      months.push(html`<div class="${year === thisYear && m === Number(today.slice(5, 7)) ? 'cur' : ''}"><h4>${monthName(m)}</h4><div class="yrb-g">${cells}</div></div>`);
    }
    const yr = $('#yr', view);
    setHTML(yr, months);
    // Am Smartphone ist die Jahresübersicht ein seitlich wischbarer Streifen: beim aktuellen Monat beginnen
    const cur = yr.querySelector('.cur');
    if (cur && yr.scrollWidth > yr.clientWidth) yr.scrollLeft += cur.getBoundingClientRect().left - yr.getBoundingClientRect().left - parseFloat(getComputedStyle(yr).paddingLeft);

    // ----- Tage je Art; Urlaub = genommen + geplant (wie im Urlaubskonto, einschließlich Betriebsferien) -----
    const dayStats = { ...data.stats, vacation: Math.round((q.taken + q.planned) * 10) / 10 };
    const tiles = ['vacation', ...OTHER_TYPES].map(k => html`<div class="st-i t-${TYPE_CLASS[k]}"><i></i><span>${t(`type.${k}`)}</span><b>${fmtNum(dayStats[k] || 0)}</b></div>`);
    // Nur mit freigegebener Krank-Markierung: wie viele der „abwesend“-Tage man selbst als krank markiert hat
    if ('sickDays' in data) tiles.push(html`<div class="st-i sub"><span>${icon('lock', 13)} ${t('mine.sickOf')}</span><b>${fmtNum(data.sickDays)}</b></div>`);
    setHTML($('#stats', view), tiles);
  }

  /** Eigenen Jahresanspruch ändern, zum Beispiel bei Teilzeit. */
  function entitlementDialog() {
    const modal = openModal(
      html`<div class="uk-dlg-h"><h2>${t('mine.entitlementTitle', { year })}</h2><button class="uk-ibtn" data-close title="${t('action.close')}">${icon('x', 18)}</button></div>
        <form class="uk-dlg-b uk-form" id="myEnt">
          <label class="uk-field"><span class="uk-label">${t('dept.entitlementDays')}</span><input class="uk-input" name="days" inputmode="decimal" value="${fmtNum(data.quota.entitlement)}" required></label>
          <p class="uk-hint">${t('mine.entitlementHint', { year })}</p>
          <div class="uk-error" id="myEntErr"></div>
        </form>
        <div class="uk-dlg-f"><button class="uk-btn" data-close>${t('action.cancel')}</button><button class="uk-btn primary" id="myEntSave">${t('action.save')}</button></div>`,
      { size: 'sm' }
    );
    const form = modal.el.querySelector('#myEnt');
    const save = modal.el.querySelector('#myEntSave');
    const submit = () =>
      busy(save, async () => {
        const days = Number(String(form.days.value).trim().replace(',', '.'));
        try {
          await api.put('/me/entitlement', { year, days });
          modal.close();
          toast(t('dept.entitlementSaved'));
          dataChanged();
        } catch (err) {
          modal.el.querySelector('#myEntErr').textContent = errorText(err);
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
    if (e.target.closest('[data-act="entitlement"]')) return entitlementDialog();
    if (e.target.closest('[data-act="thisyear"]')) {
      year = Number(S.today.slice(0, 4));
      return load();
    }
    if (e.target.closest('[data-act="copy"]')) {
      const ok = await copyText(me.icalUrl);
      return toast(ok ? t('ical.copied') : t('ical.copyFailed'), { error: !ok });
    }
    const dayCell = e.target.closest('.yrb-g i[data-d]');
    if (dayCell) {
      const iso = dayCell.dataset.d;
      const a = data.absences.find(x => iso >= x.start && iso <= x.end);
      return openAbsenceDialog(a ? editArgsOf(a) : { start: iso });
    }
    const item = e.target.closest('.upc-i[data-a]');
    if (item) {
      const a = [...data.absences, ...(data.rejected || [])].find(x => String(x.id) === item.dataset.a);
      if (a) openAbsenceDialog(editArgsOf(a));
    }
  }
  const onChanged = () => load();
  view.addEventListener('click', onClick);
  document.addEventListener('uk:changed', onChanged);

  await load();

  return () => {
    seq++;
    view.removeEventListener('click', onClick);
    document.removeEventListener('uk:changed', onChanged);
  };
}
