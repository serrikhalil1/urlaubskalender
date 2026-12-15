// Kalender: Übersicht aller Personen nach Abteilung.
// Am PC als Raster (Woche oder Monat), am Smartphone als Tagesliste, Personenansicht oder Raster.
import { TYPES, TYPE_CLASS, editArgsOf, isPrivate, openAbsenceDialog } from '../absence-dialog.js';
import { api, errorText } from '../api.js';
import { addDays, addMonths, diffDays, fmtDate, fmtDay, fmtLongDate, fmtNum, fmtRange, isWeekend, isoWeek, mondayOf, monthEnd, monthName, monthStart, t, tn, weekday, weekdayShort } from '../i18n.js';
import { S } from '../state.js';
import { $, debounce, fullName, html, icon, initials, setHTML, shortName } from '../ui.js';

/** Arten, die als „abwesend“ zählen (Homeoffice und Dienstreise nicht). */
const AWAY = new Set(['vacation', 'absent', 'special_leave', 'overtime', 'busy']);
const NO_DEPT = 0;
const PHONE_MAX = 600; // darunter gilt die Smartphone-Aufteilung
const PHONE_MODES = ['days', 'people', 'week'];
const DESKTOP_MODES = ['week', 'month', 'quarter'];

const store = {
  get(key, fallback) {
    try {
      return JSON.parse(localStorage.getItem(key)) ?? fallback;
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* Speicher nicht verfügbar */
    }
  }
};
const session = {
  get(key) {
    try {
      return sessionStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      sessionStorage.setItem(key, value);
    } catch {
      /* Speicher nicht verfügbar */
    }
  }
};

/** Kürzel eines Standorts für die Namensspalte, z. B. „KA“ für Karlsruhe. */
function locCode(name) {
  const words = name.trim().split(/[\s-]+/).filter(Boolean);
  return (words.length > 1 ? words.map(w => w[0]).join('') : name.slice(0, 2)).toUpperCase().slice(0, 3);
}

export async function mount(view) {
  const me = S.me;
  const app = $('#app');
  const collapseKey = `uk.collapsed.${me.id}`;
  const isPhone = () => app.clientWidth > 0 && app.clientWidth < PHONE_MAX;

  /** Ansicht ohne ausdrückliche Wahl: am Smartphone die Tagesliste, sonst je nach Breite Woche oder Monat. */
  function pickMode(phone) {
    const saved = session.get(phone ? 'uk.calModePhone' : 'uk.calMode');
    if (phone) return PHONE_MODES.includes(saved) ? saved : 'days';
    if (DESKTOP_MODES.includes(saved)) return saved;
    return app.clientWidth && app.clientWidth < 900 ? 'week' : 'month';
  }

  const phone0 = isPhone();
  const st = {
    phone: phone0,
    mode: pickMode(phone0),
    cursor: S.today,
    day: S.today, // gewählter Tag der Tagesliste
    dept: 'all',
    loc: 'all',
    q: '',
    data: null,
    jump: true,
    collapsed: store.get(collapseKey, {}),
    seq: 0
  };

  setHTML(
    view,
    html`<div class="cal">
      <div class="cal-head">
        <div class="cal-title">
          <button class="uk-ibtn b" data-act="prev" title="${t('cal.prev')}">${icon('left', 16)}</button>
          <button class="uk-ibtn b" data-act="next" title="${t('cal.next')}">${icon('right', 16)}</button>
          <h1 id="calTitle"></h1>
          <button class="uk-btn sm" data-act="today">${t('cal.today')}</button>
        </div>
        <div class="cal-tools">
          <div class="uk-seg" id="calMode"></div>
          <select class="uk-select" id="fDept" aria-label="${t('cal.department')}"></select>
          <select class="uk-select" id="fLoc" aria-label="${t('cal.location')}"></select>
          <label class="uk-search">${icon('search', 15)}<input id="fQ" type="search" placeholder="${t('cal.search')}" aria-label="${t('cal.search')}"></label>
        </div>
      </div>
      <div class="cal-sub">
        <div class="cal-today" id="calToday"></div>
        <div class="uk-legend" id="calLegend"></div>
      </div>
      <div class="wc" id="wc"><div class="wc-scroll" id="wcScroll"><div class="wc-inner" id="wcInner"></div></div></div>
      <div class="ml" id="calList" hidden><div id="mlTop"></div><div class="ml-scroll" id="mlBody"></div></div>
    </div>`
  );
  const inner = $('#wcInner', view);
  const scroll = $('#wcScroll', view);
  const pop = document.createElement('div');
  pop.className = 'uk-pop';
  pop.hidden = true;
  app.appendChild(pop);

  setHTML(
    $('#calLegend', view),
    html`${TYPES.filter(k => k !== 'absent').map(k => html`<span class="uk-lg t-${TYPE_CLASS[k]}"><i></i>${t(`type.${k}`)}</span>`)}
      <span class="uk-lg t-X" title="${t('cal.busyHint')}"><i class="hatch"></i>${t('type.busy')}</span>
      <span class="uk-lg"><i class="lghol"></i>${t('cal.holiday')}</span>`
  );

  function renderModeSeg() {
    const options = st.phone
      ? [['days', t('cal.modeDays')], ['people', t('cal.modePeople')], ['week', t('cal.modeGrid')]]
      : [['week', t('cal.week')], ['month', t('cal.month')], ['quarter', t('cal.quarter')]];
    setHTML($('#calMode', view), options.map(([v, label]) => html`<button data-v="${v}" aria-pressed="${String(v === st.mode)}">${label}</button>`));
  }

  // ---------- Zeitraum ----------
  function viewDays() {
    const monthly = st.mode === 'month' || st.mode === 'quarter';
    const from = monthly ? monthStart(st.cursor) : mondayOf(st.cursor);
    const to = st.mode === 'quarter' ? monthEnd(addMonths(from, 2)) : monthEnd(st.cursor);
    const n = monthly ? diffDays(from, to) + 1 : 7;
    return Array.from({ length: n }, (_, i) => addDays(from, i));
  }

  async function load() {
    const days = viewDays();
    const seq = ++st.seq;
    view.querySelector('.cal').classList.add('wc-loading');
    try {
      const data = await api.get(`/calendar?from=${days[0]}&to=${days[days.length - 1]}`);
      if (seq !== st.seq) return;
      st.data = data;
      S.today = data.today;
      fillFilters();
      render();
    } catch (err) {
      if (seq !== st.seq) return;
      $('#wc', view).hidden = false;
      $('#calList', view).hidden = true;
      setHTML(inner, html`<div class="wc-empty">${errorText(err)}</div>`);
    } finally {
      if (seq === st.seq) view.querySelector('.cal').classList.remove('wc-loading');
    }
  }

  function fillFilters() {
    const d = st.data;
    const hasNone = d.people.some(p => p.departmentId == null);
    setHTML(
      $('#fDept', view),
      html`<option value="all">${t('cal.allDepartments')}</option>${d.departments.map(x => html`<option value="${x.id}">${x.name}</option>`)}${hasNone ? html`<option value="${NO_DEPT}">${t('cal.noDepartment')}</option>` : ''}`
    );
    setHTML($('#fLoc', view), html`<option value="all">${t('cal.allLocations')}</option>${S.locations.map(x => html`<option value="${x.id}">${x.name}</option>`)}`);
    $('#fDept', view).value = String(st.dept);
    $('#fLoc', view).value = String(st.loc);
    if ($('#fDept', view).value !== String(st.dept)) st.dept = 'all';
    if ($('#fLoc', view).value !== String(st.loc)) st.loc = 'all';
  }

  // ---------- Gemeinsame Helfer ----------
  const col = i => 2 + i * 2;
  const deptOf = p => p.departmentId ?? NO_DEPT;
  const isCollapsed = id => {
    if (st.dept !== 'all' || st.q.trim()) return false;
    if (id in st.collapsed) return st.collapsed[id];
    return !(id === me.departmentId || me.led.includes(id));
  };
  const covers = (a, date) => date >= a.start && date <= a.end;
  const appliesTo = (period, departmentId) => period.departmentId == null || period.departmentId === departmentId;
  const holidayOf = (p, date) => st.data.holidays[p.locationId || 0]?.[date] || null;
  const editArgs = editArgsOf;

  function shownPeople() {
    const q = st.q.trim().toLowerCase();
    return st.data.people.filter(p => (st.dept === 'all' || String(deptOf(p)) === String(st.dept)) && (st.loc === 'all' || String(p.locationId) === String(st.loc)) && (!q || fullName(p).toLowerCase().includes(q)));
  }

  function absencesByUser() {
    const map = new Map();
    for (const a of st.data.absences) {
      if (!map.has(a.userId)) map.set(a.userId, []);
      map.get(a.userId).push(a);
    }
    return map;
  }

  /** Abteilungen in Anzeigereihenfolge: eigene zuerst, dann geleitete, dann die übrigen. */
  function groups() {
    const d = st.data;
    const list = [...d.departments];
    if (d.people.some(p => p.departmentId == null)) list.push({ id: NO_DEPT, name: t('cal.noDepartment'), leads: [] });
    const rank = g => (g.id === me.departmentId ? 0 : me.led.includes(g.id) ? 1 : g.id === NO_DEPT ? 3 : 2);
    return list.sort((a, b) => rank(a) - rank(b));
  }

  /** Feiertag an einem Datum über alle Standorte: { name, all, locations } oder null. */
  function holidayInfo(date) {
    const d = st.data;
    const locs = S.locations.length ? S.locations : [{ id: 0, name: '' }];
    const hits = locs.filter(l => d.holidays[l.id]?.[date]);
    if (!hits.length) return null;
    return { name: t(`holiday.${d.holidays[hits[0].id][date]}`), all: hits.length === locs.length, locations: hits.map(l => l.name).filter(Boolean).join(', ') };
  }

  /** Zusammenfassung eines Tages über die angezeigten Personen. */
  function daySummary(people, byUser, date) {
    let away = 0;
    let home = 0;
    let trip = 0;
    for (const p of people) {
      const a = (byUser.get(p.id) || []).find(x => covers(x, date));
      if (!a) continue;
      if (AWAY.has(a.type)) away++;
      else if (a.type === 'homeoffice') home++;
      else trip++;
    }
    return { away, home, trip };
  }

  // =====================================================================
  // Raster (Woche, Monat)
  // =====================================================================

  /**
   * Hintergrund je Zeile: Wochenenden als getönte Fläche mit Rand (unter den Balken), „heute“ als Spalte
   * und eine Maske, die die Schraffur über den Balken auf die Wochenend-Spalten begrenzt.
   */
  function stripes(days) {
    const n = days.length;
    const pct = i => `${((i / n) * 100).toFixed(4)}%`;
    const tint = [];
    const mask = [];
    let today = 'none';
    days.forEach((date, i) => {
      const a = pct(i);
      const b = pct(i + 1);
      if (isWeekend(date)) {
        const first = i === 0 || !isWeekend(days[i - 1]);
        const last = i === n - 1 || !isWeekend(days[i + 1]);
        tint.push(`transparent ${a}`);
        if (first) tint.push(`var(--uk-border) ${a}`, `var(--uk-border) calc(${a} + 1px)`, `var(--wk) calc(${a} + 1px)`);
        else tint.push(`var(--wk) ${a}`);
        if (last) tint.push(`var(--wk) calc(${b} - 1px)`, `var(--uk-border) calc(${b} - 1px)`, `var(--uk-border) ${b}`);
        else tint.push(`var(--wk) ${b}`);
        tint.push(`transparent ${b}`);
        mask.push(`transparent ${a}`, `#000 ${a}`, `#000 ${b}`, `transparent ${b}`);
      }
      if (date === st.data.today) {
        today = `linear-gradient(90deg, transparent ${a}, var(--todl) ${a}, var(--todl) calc(${a} + 1px), var(--tod) calc(${a} + 1px), var(--tod) calc(${b} - 1px), var(--todl) calc(${b} - 1px), var(--todl) ${b}, transparent ${b})`;
      }
    });
    const veil = tint.length ? [`linear-gradient(90deg, ${tint.join(', ')})`] : [];
    if (st.mode === 'quarter') {
      const lines = [];
      days.forEach((date, i) => {
        if (i > 0 && date.endsWith('-01')) lines.push(`transparent ${pct(i)}`, `var(--uk-border-strong) ${pct(i)}`, `var(--uk-border-strong) calc(${pct(i)} + 1px)`, `transparent calc(${pct(i)} + 1px)`);
      });
      if (lines.length) veil.unshift(`linear-gradient(90deg, ${lines.join(', ')})`);
    }
    inner.style.setProperty('--we-veil', veil.length ? veil.join(', ') : 'none');
    inner.style.setProperty('--we-mask', mask.length ? `linear-gradient(90deg, ${mask.join(', ')})` : 'linear-gradient(transparent, transparent)');
    inner.style.setProperty('--today-stripe', today);
  }

  function headHTML(days, count) {
    const d = st.data;
    const n = days.length;
    const quarter = st.mode === 'quarter';
    const cells = days.map((date, i) => {
      const wd = weekday(date);
      const cls = ['wc-day'];
      const info = holidayInfo(date);
      if (wd === 0 || wd === 6) cls.push('we');
      if (date === d.today) cls.push('today');
      let tip = '';
      if (info) {
        cls.push(info.all ? 'hol' : 'rhol');
        tip = info.all ? info.name : `${info.name} (${info.locations})`;
      }
      if (quarter) {
        // 3-Monats-Ansicht: oben der Monatsname, darunter die Kalenderwoche (montags), unten der Tag
        const first = i === 0 || date.endsWith('-01');
        if (first && i > 0) cls.push('ms');
        return html`<div class="${cls.join(' ')}" data-gc="${col(i)} / span 2" title="${tip || fmtLongDate(date)}"><span class="wd">${wd === 1 ? isoWeek(date) : ''}</span><span class="dn">${Number(date.slice(8))}</span></div>`;
      }
      // Nur die Nummer: Die Beschriftung „KW“ steht einmal ganz links in der Zeile
      const kw = wd === 1 || (i === 0 && wd >= 2 && wd <= 4) ? html`<span class="kw">${isoWeek(date)}</span>` : '';
      return html`<div class="${cls.join(' ')}" data-gc="${col(i)} / span 2" title="${tip}">${kw}<span class="wd">${weekdayShort(date)}</span><span class="dn">${Number(date.slice(8))}</span></div>`;
    });
    // 3-Monats-Ansicht: eigenes Band über den Tagen, der Monatsname steht mittig zwischen zwei Linien
    const bands = [];
    if (quarter) {
      let from = 0;
      days.forEach((date, i) => {
        if (i === n - 1 || days[i + 1].endsWith('-01')) {
          bands.push(html`<div class="wc-mo" data-gc="${col(from)} / ${col(i) + 2}"><span>${monthName(Number(date.slice(5, 7)))} ${date.slice(0, 4)}</span></div>`);
          from = i + 1;
        }
      });
    }
    return html`<div class="wc-head"><div class="wc-row wc-headrow"><div class="wc-name wc-corner"><span class="kwl">${t('cal.kw')}</span>${tn('cal.people', count)}</div>${cells}${bands}</div></div>`;
  }

  /** Balken über mehrere Tage in einer Abteilungszeile (Urlaubssperre, Betriebsferien). */
  function bandHTML(period, days, cls, iconName, label) {
    const first = days[0];
    const last = days[days.length - 1];
    if (period.end < first || period.start > last) return '';
    const si = Math.max(0, diffDays(first, period.start));
    const ei = Math.min(days.length - 1, diffDays(first, period.end));
    return html`<div class="wc-band ${cls}" data-gc="${col(si)} / ${col(ei) + 2}" title="${label}: ${fmtRange(period.start, period.end)}">${iconName ? icon(iconName, 12) : ''}<span>${label}</span></div>`;
  }

  function groupHTML(dept, members, days, collapsed, byUser) {
    const d = st.data;
    const low = d.understaffed[dept.id] || {};
    const blocks = d.blocks.filter(b => appliesTo(b, dept.id));
    const company = d.companyHolidays.filter(c => appliesTo(c, dept.id));
    const pills = [];
    days.forEach((date, i) => {
      if (isWeekend(date)) return;
      if (holidayInfo(date)?.all) {
        pills.push(html`<i class="wc-cell holbg" data-gc="${col(i)} / span 2"></i><i class="wc-cell hol" data-gc="${col(i)} / span 2"></i>`);
        return;
      }
      if (blocks.some(b => covers(b, date)) || company.some(c => covers(c, date))) return;
      if (date in low) {
        pills.push(html`<b class="wc-cnt warn" data-gc="${col(i)} / span 2" title="${t('cal.understaffed', { present: fmtNum(low[date]), min: dept.minStaff })}">${icon('warn', 12)}</b>`);
      }
    });
    const leads = (dept.leads || []).map(id => d.people.find(p => p.id === id)).filter(Boolean).map(fullName);
    return html`<div class="wc-row wc-group ${collapsed ? 'col' : ''}" data-g="${dept.id}">
      <div class="wc-name" title="${leads.length ? `${t('cal.leads')}: ${leads.join(', ')}` : ''}"><span class="chev">${icon('down', 14)}</span><span>${dept.name}</span><span class="gc">${members.length}</span>${dept.managed && dept.minStaff ? html`<span class="gmin">${t('cal.minStaff', { n: dept.minStaff })}</span>` : ''}</div>
      ${pills}
      ${blocks.map(b => bandHTML(b, days, 'blk', 'lock', t('cal.block', { name: b.name })))}
      ${company.map(c => bandHTML(c, days, 'bfb', null, c.name))}
    </div>`;
  }

  function rowHTML(p, days, byUser, leadIds) {
    const d = st.data;
    const isMe = p.id === me.id;
    const editable = isMe || p.managed;
    const first = days[0];
    const last = days[days.length - 1];
    const n = days.length;
    const loc = S.locations.find(l => l.id === p.locationId);
    const parts = [];
    days.forEach((date, i) => {
      const key = holidayOf(p, date);
      // Feiertage unter der Woche: Tönung unter den Balken, Schraffur darüber (Wochenenden zeichnet die Zeile selbst)
      if (key && !isWeekend(date)) {
        parts.push(html`<i class="wc-cell holbg" data-gc="${col(i)} / span 2"></i><i class="wc-cell hol" data-gc="${col(i)} / span 2" title="${t(`holiday.${key}`)}"></i>`);
      }
    });
    const span = (period, cls) => {
      if (period.end < first || period.start > last) return;
      const si = Math.max(0, diffDays(first, period.start));
      const ei = Math.min(n - 1, diffDays(first, period.end));
      parts.push(html`<i class="wc-cell ${cls}" data-gc="${col(si)} / ${col(ei) + 2}"></i>`);
    };
    for (const c of d.companyHolidays) if (appliesTo(c, p.departmentId)) span(c, 'bf');
    for (const b of d.blocks) if (appliesTo(b, p.departmentId)) span(b, 'blk');

    for (const a of byUser.get(p.id) || []) {
      if (a.end < first || a.start > last) continue;
      const si = Math.max(0, diffDays(first, a.start));
      const ei = Math.min(n - 1, diffDays(first, a.end));
      const cl = a.start < first;
      const cr = a.end > last;
      const gc = `${col(si) + (a.startHalf && !cl ? 1 : 0)} / ${col(ei) + 2 - (a.endHalf && !cr ? 1 : 0)}`;
      const tc = TYPE_CLASS[a.type];
      const restricted = a.full && isPrivate(a);
      parts.push(html`<span class="wc-bar t-${tc} ${cl ? 'cl' : ''} ${cr ? 'cr' : ''} ${a.full ? 'editable' : ''} ${a.pending ? 'pend' : ''}" data-gc="${gc}" data-a="${a.id}"></span>`);
      parts.push(html`<span class="wc-lbl t-${tc}" data-gc="${gc}"><span class="lf">${t(`type.short.${a.type}`)}</span><span class="ls">${t(`type.code.${a.type}`)}</span>${restricted ? icon('eyeoff', 12) : ''}</span>`);
    }
    return html`<div class="wc-row ${isMe ? 'me' : ''}" data-p="${p.id}">
      <div class="wc-name"><span class="uk-av ${isMe ? 'me' : ''}">${initials(p.firstName, p.lastName)}</span><span class="pn" title="${fullName(p)}"><span class="nf">${fullName(p)}</span><span class="ns">${shortName(p)}</span></span>${leadIds.has(p.id) ? html`<em class="tl" title="${t('role.leadShort')}">${t('cal.leadTag')}</em>` : ''}<span class="sp"></span>${loc ? html`<span class="pl" title="${t('cal.locationOf', { name: loc.name, state: S.states[loc.state] || loc.state })}">${locCode(loc.name)}</span>` : ''}${'rest' in p ? html`<span class="pr" title="${t('cal.rest', { year: d.quotaYear, n: fmtNum(p.rest) })}">${fmtNum(p.rest)}</span>` : ''}</div>
      ${editable ? html`<b class="wc-hit" data-gc="2 / -1" title="${t(isMe ? 'cal.clickToAdd' : 'cal.clickToAddFor', { name: p.firstName })}"></b>` : ''}
      ${parts}
    </div>`;
  }

  function leadIdsOf() {
    const d = st.data;
    const ids = new Set();
    for (const dept of d.departments) for (const id of dept.leads) if (d.people.find(p => p.id === id)?.departmentId === dept.id) ids.add(id);
    return ids;
  }

  function renderGrid(days, people, byUser) {
    const d = st.data;
    const n = days.length;
    const first = days[0];
    const last = days[n - 1];
    inner.style.setProperty('--cols', n * 2);
    inner.style.setProperty('--n', n);
    stripes(days);
    const leadIds = leadIdsOf();
    const out = [headHTML(days, people.length)];
    for (const g of groups()) {
      const members = people.filter(p => deptOf(p) === g.id).sort((a, b) => (b.id === me.id) - (a.id === me.id));
      if (!members.length) continue;
      const collapsed = isCollapsed(g.id);
      out.push(groupHTML(g, members, days, collapsed, byUser));
      if (!collapsed) for (const p of members) out.push(rowHTML(p, days, byUser, leadIds));
    }
    if (!people.length) out.push(html`<div class="wc-empty">${t('cal.nobody')}</div>`);
    setHTML(inner, out);

    // Zusammenfassung für heute (nur wenn heute im angezeigten Zeitraum liegt)
    const todayEl = $('#calToday', view);
    if (d.today >= first && d.today <= last) {
      const s = daySummary(people, byUser, d.today);
      setHTML(
        todayEl,
        html`${t('cal.todayLine', { date: fmtDate(d.today, { year: false }) })} <b>${s.away}</b> ${t('cal.away')}<span class="dotsep">·</span><b>${s.home}</b> ${t('cal.homeoffice')}${s.trip ? html`<span class="dotsep">·</span><b>${s.trip}</b> ${t('cal.businessTrip')}` : ''}`
      );
    } else {
      todayEl.textContent = '';
    }

    if (st.jump) {
      st.jump = false;
      const cell = inner.querySelector('.wc-day.today');
      scroll.scrollLeft = cell ? Math.max(0, cell.offsetLeft - inner.querySelector('.wc-corner').offsetWidth - cell.offsetWidth * 2) : 0;
    }
  }

  // =====================================================================
  // Smartphone: Tagesliste
  // =====================================================================

  /** Zeitraum und Zusätze eines Eintrags, bezogen auf den gewählten Tag. */
  function entrySub(a, date) {
    const parts = [];
    if (a.start === a.end) parts.push(a.startHalf ? t('half.pm') : a.endHalf ? t('half.am') : t('cal.onlyDay'));
    else {
      parts.push(`${fmtDate(a.start, { year: false })} – ${fmtDate(a.end, { year: false })}`);
      if (a.startHalf && date === a.start) parts.push(t('half.start'));
      if (a.endHalf && date === a.end) parts.push(t('half.end'));
    }
    if (a.substitute) parts.push(t('pop.substitute', { name: a.substitute }));
    if (a.pending) parts.push(t('req.pending'));
    return parts.join(' · ');
  }

  function renderDays(days, people, byUser) {
    const d = st.data;
    if (!days.includes(st.day)) st.day = days.includes(d.today) ? d.today : days[(weekday(st.day) + 6) % 7];
    const date = st.day;

    // Wochenstreifen mit Anzahl der Einträge je Tag
    setHTML(
      $('#mlTop', view),
      html`<div class="ml-strip">${days.map(day => {
        let count = 0;
        for (const p of people) if ((byUser.get(p.id) || []).some(a => covers(a, day))) count++;
        const off = isWeekend(day) || Boolean(holidayInfo(day)?.all);
        return html`<button class="ml-day ${off ? 'off' : ''} ${day === d.today ? 'today' : ''}" data-day="${day}" aria-pressed="${String(day === date)}" title="${fmtLongDate(day)}"><small>${weekdayShort(day)}</small><b>${Number(day.slice(8))}</b><em>${off ? '' : count || ''}</em></button>`;
      })}</div>`
    );

    const s = daySummary(people, byUser, date);
    const total = s.away + s.home + s.trip;
    const summary = total
      ? [s.away ? `${s.away} ${t('cal.away')}` : null, s.home ? `${s.home} ${t('cal.homeoffice')}` : null, s.trip ? `${s.trip} ${t('cal.businessTrip')}` : null].filter(Boolean).join(' · ')
      : t('cal.nobodyAway');

    // Hinweise zum Tag: Feiertag, Betriebsferien, Urlaubssperre, unterschrittene Mindestbesetzung
    const scoped = period => st.dept === 'all' || period.departmentId == null || String(period.departmentId) === String(st.dept);
    const withScope = (text, period) => (period.departmentId == null ? text : t('cal.scope', { text, department: d.departments.find(x => x.id === period.departmentId)?.name || '' }));
    const notes = [];
    const info = holidayInfo(date);
    if (info) notes.push(html`<div class="uk-note info">${icon('cal', 15)}<div>${info.all ? t('cal.holidayLine', { name: info.name }) : t('cal.holidayIn', { name: info.name, locations: info.locations })}</div></div>`);
    for (const c of d.companyHolidays) if (covers(c, date) && scoped(c)) notes.push(html`<div class="uk-note info">${icon('cal', 15)}<div>${withScope(t('cal.companyLine', { name: c.name }), c)}</div></div>`);
    for (const b of d.blocks) if (covers(b, date) && scoped(b)) notes.push(html`<div class="uk-note danger">${icon('lock', 15)}<div>${withScope(t('cal.blockLine', { name: b.name }), b)}</div></div>`);
    for (const dept of d.departments) {
      const present = d.understaffed[dept.id]?.[date];
      if (present != null && (st.dept === 'all' || String(dept.id) === String(st.dept))) {
        notes.push(html`<div class="uk-note warn">${icon('warn', 15)}<div>${t('cal.lowLine', { department: dept.name, present: fmtNum(present), min: dept.minStaff })}</div></div>`);
      }
    }

    const cards = [];
    for (const g of groups()) {
      const items = [];
      for (const p of people.filter(x => deptOf(x) === g.id).sort((a, b) => (b.id === me.id) - (a.id === me.id))) {
        for (const a of byUser.get(p.id) || []) {
          if (!covers(a, date)) continue;
          const restricted = a.full && isPrivate(a);
          const inside = html`<span class="uk-av ${p.id === me.id ? 'me' : ''}">${initials(p.firstName, p.lastName)}</span>
            <span class="ml-m"><b>${fullName(p)}</b><span>${entrySub(a, date)}</span></span>
            ${restricted ? html`<span class="ml-eye" title="${t('pop.visibility', { dept: t(`vis.level.${a.visDept}`), company: t(`vis.level.${a.visCompany}`) })}">${icon('eyeoff', 15)}</span>` : ''}
            <span class="uk-tag t-${TYPE_CLASS[a.type]}">${t(`type.short.${a.type}`)}</span>`;
          items.push(a.full ? html`<button class="ml-it" data-a="${a.id}">${inside}</button>` : html`<div class="ml-it">${inside}</div>`);
        }
      }
      if (items.length) cards.push(html`<div class="ml-g"><div class="ml-gh"><span>${g.name}</span><span class="gc">${items.length}</span></div>${items}</div>`);
    }

    setHTML(
      $('#mlBody', view),
      html`<div class="ml-dh"><b>${date === d.today ? `${t('cal.todayPrefix')} · ` : ''}${fmtLongDate(date)}</b><span>${summary}</span></div>
        ${notes.length ? html`<div class="ml-info">${notes}</div>` : ''}
        ${cards.length ? cards : html`<div class="ml-empty">${t(isWeekend(date) ? 'cal.weekendText' : 'cal.nobodyAwayText')}</div>`}
        <button class="uk-btn block" data-add="${date}">${icon('plus', 16)}${t('cal.addOnDay')}</button>`
    );
  }

  // =====================================================================
  // Smartphone: Personenansicht (je Person sieben Tagesfelder)
  // =====================================================================
  function renderPeople(days, people, byUser) {
    const d = st.data;
    setHTML(
      $('#mlTop', view),
      html`<div class="mp-hd"><div class="mp-wk">${days.map(day => {
        const off = isWeekend(day) || Boolean(holidayInfo(day)?.all);
        return html`<span class="${off ? 'off' : ''} ${day === d.today ? 'today' : ''}" title="${fmtLongDate(day)}">${weekdayShort(day)}<b>${Number(day.slice(8))}</b></span>`;
      })}</div></div>`
    );

    const cell = (p, day, editable) => {
      const list = (byUser.get(p.id) || []).filter(a => covers(a, day));
      const today = day === d.today ? 'today' : '';
      if (list.length > 1) {
        // vormittags und nachmittags unterschiedliche Einträge
        const sorted = [...list].sort((x, y) => (x.endHalf && day === x.end ? -1 : 1) - (y.endHalf && day === y.end ? -1 : 1));
        return html`<span class="mp-c split ${today}">${sorted.slice(0, 2).map(a => html`<i class="t-${TYPE_CLASS[a.type]}"></i>`)}</span>`;
      }
      if (list.length === 1) {
        const a = list[0];
        const free = isWeekend(day) || Boolean(holidayOf(p, day));
        const half = free ? 'free' : a.startHalf && day === a.start ? 'h1' : a.endHalf && day === a.end ? 'h2' : '';
        const cls = `mp-c f t-${TYPE_CLASS[a.type]} ${half} ${today} ${a.pending ? 'pend' : ''}`;
        const label = half ? '' : t(`type.code.${a.type}`);
        return a.full ? html`<button class="${cls}" data-a="${a.id}" title="${t(`type.${a.type}`)}">${label}</button>` : html`<span class="${cls}" title="${t(`type.${a.type}`)}">${label}</span>`;
      }
      const key = holidayOf(p, day);
      if (isWeekend(day) || key) return html`<span class="mp-c off ${today}" title="${key ? t(`holiday.${key}`) : ''}"></span>`;
      const company = d.companyHolidays.find(c => covers(c, day) && appliesTo(c, p.departmentId));
      if (company) return html`<span class="mp-c bf ${today}" title="${company.name}"></span>`;
      return editable ? html`<button class="mp-c ${today}" data-d="${day}" data-p="${p.id}" title="${t(p.id === me.id ? 'cal.clickToAdd' : 'cal.clickToAddFor', { name: p.firstName })}"></button>` : html`<span class="mp-c ${today}"></span>`;
    };

    const cards = [];
    for (const g of groups()) {
      const members = people.filter(p => deptOf(p) === g.id).sort((a, b) => (b.id === me.id) - (a.id === me.id));
      if (!members.length) continue;
      const collapsed = isCollapsed(g.id);
      cards.push(html`<div class="ml-g ${collapsed ? 'col' : ''}">
        <button class="ml-gh" data-g="${g.id}"><span class="chev">${icon('down', 13)}</span><span>${g.name}</span><span class="gc">${members.length}</span></button>
        ${collapsed
          ? ''
          : members.map(p => {
              const editable = p.id === me.id || p.managed;
              return html`<div class="mp-p ${p.id === me.id ? 'me' : ''}">
                <div class="mp-n"><span class="uk-av ${p.id === me.id ? 'me' : ''}">${initials(p.firstName, p.lastName)}</span><span class="nm">${fullName(p)}</span>${'rest' in p ? html`<span class="pr" title="${t('cal.rest', { year: d.quotaYear, n: fmtNum(p.rest) })}">${fmtNum(p.rest)}</span>` : ''}</div>
                <div class="mp-wk">${days.map(day => cell(p, day, editable))}</div>
              </div>`;
            })}
      </div>`);
    }
    setHTML($('#mlBody', view), cards.length ? cards : html`<div class="ml-empty">${t('cal.nobody')}</div>`);
  }

  // =====================================================================
  // Zeichnen
  // =====================================================================
  function render() {
    const d = st.data;
    if (!d) return;
    const days = viewDays();
    const first = days[0];
    const last = days[days.length - 1];
    const list = st.mode === 'days' || st.mode === 'people';
    const root = view.querySelector('.cal');
    root.classList.toggle('is-days', st.mode === 'days');
    root.classList.toggle('is-people', st.mode === 'people');
    root.classList.toggle('is-quarter', st.mode === 'quarter');
    $('#wc', view).hidden = list;
    $('#calList', view).hidden = !list;
    const monthTitle = date => `${monthName(Number(date.slice(5, 7)))} ${date.slice(0, 4)}`;
    $('#calTitle', view).textContent = st.mode === 'quarter' ? `${monthTitle(first)} – ${monthTitle(last)}` : st.mode === 'month' ? monthTitle(st.cursor) : `${t('cal.kw')} ${isoWeek(first)} · ${fmtDay(first)} – ${fmtDate(last, { weekday: false })}`;
    renderModeSeg();
    const people = shownPeople();
    const byUser = absencesByUser();
    if (st.mode === 'days') renderDays(days, people, byUser);
    else if (st.mode === 'people') renderPeople(days, people, byUser);
    else renderGrid(days, people, byUser);
  }

  // ---------- Hinweis-Karte beim Überfahren eines Balkens ----------
  function showPop(bar) {
    const d = st.data;
    const a = d.absences.find(x => String(x.id) === bar.dataset.a);
    const p = a && d.people.find(x => x.id === a.userId);
    if (!a || !p) return;
    const lines = [html`<div class="ph"><span class="uk-tag t-${TYPE_CLASS[a.type]}">${t(`type.${a.type}`)}</span><b>${fullName(p)}</b></div>`];
    const half = a.start === a.end ? (a.startHalf ? ` · ${t('half.pm')}` : a.endHalf ? ` · ${t('half.am')}` : '') : `${a.startHalf ? ` · ${t('half.start')}` : ''}${a.endHalf ? ` · ${t('half.end')}` : ''}`;
    lines.push(html`<div class="pr2">${fmtRange(a.start, a.end)}${half}</div>`);
    if (a.pending) lines.push(html`<div class="pr2">${icon('clock', 13)}<span>${t('req.pendingLong')}</span></div>`);
    if (a.type === 'busy') lines.push(html`<div class="pr2">${t('cal.busyHint')}</div>`);
    if (a.type === 'absent') lines.push(html`<div class="pr2">${t('mine.noReason')}</div>`);
    if (a.sick) lines.push(html`<div class="pr2">${icon('lock', 13)}<span>${t('pop.markedSick')}</span></div>`);
    // eigene Notiz: nur für einen selbst
    if (a.note) lines.push(html`<div class="pr2 pnote">${icon('lock', 13)}<span>${a.note}</span></div>`);
    if ('days' in a) lines.push(html`<div class="pr2">${a.type === 'vacation' ? tn('pop.vacationDays', a.days) : tn('pop.workDays', a.days)}</div>`);
    if (a.substitute) lines.push(html`<div class="pr2">${t('pop.substitute', { name: a.substitute })}</div>`);
    if (a.full && isPrivate(a) && a.type !== 'absent') {
      lines.push(html`<div class="pr2">${icon('eyeoff', 13)}<span>${t('pop.visibility', { dept: t(`vis.level.${a.visDept}`), company: t(`vis.level.${a.visCompany}`) })}</span></div>`);
    }
    if (a.full) lines.push(html`<div class="pr2">${t('pop.clickToEdit')}</div>`);
    setHTML(pop, lines);
    pop.hidden = false;
    const r = bar.getBoundingClientRect();
    const R = app.getBoundingClientRect();
    let x = r.left - R.left;
    let y = r.bottom - R.top + 6;
    x = Math.max(8, Math.min(x, R.width - pop.offsetWidth - 8));
    if (y + pop.offsetHeight > R.height - 8) y = r.top - R.top - pop.offsetHeight - 6;
    pop.style.left = `${x}px`;
    pop.style.top = `${y}px`;
  }

  // ---------- Bedienung ----------
  function shift(step) {
    if (st.mode === 'month' || st.mode === 'quarter') st.cursor = addMonths(monthStart(st.cursor), st.mode === 'quarter' ? 3 * step : step);
    else {
      st.cursor = addDays(st.cursor, 7 * step);
      st.day = addDays(st.day, 7 * step);
    }
    st.jump = true;
    load();
  }

  function openEdit(id) {
    const a = st.data.absences.find(x => String(x.id) === String(id));
    if (a?.full) {
      pop.hidden = true;
      openAbsenceDialog(editArgs(a));
    }
  }

  function onClick(e) {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'prev') return shift(-1);
    if (act === 'next') return shift(1);
    if (act === 'today') {
      st.cursor = S.today;
      st.day = S.today;
      st.jump = true;
      return load();
    }
    const modeBtn = e.target.closest('#calMode button');
    if (modeBtn) {
      const weekBased = m => m !== 'month' && m !== 'quarter';
      const reload = st.mode !== modeBtn.dataset.v && !(weekBased(st.mode) && weekBased(modeBtn.dataset.v));
      st.mode = modeBtn.dataset.v;
      session.set(st.phone ? 'uk.calModePhone' : 'uk.calMode', st.mode);
      st.jump = true;
      return reload ? load() : render();
    }
    // Tagesliste
    const dayBtn = e.target.closest('.ml-day');
    if (dayBtn) {
      st.day = dayBtn.dataset.day;
      st.cursor = st.day;
      render();
      $('#mlBody', view).scrollTop = 0;
      return undefined;
    }
    const item = e.target.closest('.ml-it[data-a], .mp-c[data-a]');
    if (item) return openEdit(item.dataset.a);
    const add = e.target.closest('[data-add]');
    if (add) return openAbsenceDialog({ start: add.dataset.add });
    const empty = e.target.closest('.mp-c[data-d]');
    if (empty) {
      const userId = Number(empty.dataset.p);
      return openAbsenceDialog(userId === me.id ? { start: empty.dataset.d } : { userId, start: empty.dataset.d });
    }
    // Abteilung auf- und zuklappen (Raster und Personenansicht)
    const group = e.target.closest('.wc-group .wc-name, .ml-gh[data-g]');
    if (group) {
      const id = Number(group.dataset.g ?? group.parentNode.dataset.g);
      st.collapsed[id] = !isCollapsed(id);
      store.set(collapseKey, st.collapsed);
      return render();
    }
    const bar = e.target.closest('.wc-bar');
    if (bar) return openEdit(bar.dataset.a);
    const hit = e.target.closest('.wc-hit');
    if (hit) {
      const days = viewDays();
      const r = hit.getBoundingClientRect();
      const i = Math.min(days.length - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * days.length)));
      if (isWeekend(days[i])) return undefined;
      const userId = Number(hit.parentNode.dataset.p);
      return openAbsenceDialog(userId === me.id ? { start: days[i] } : { userId, start: days[i] });
    }
    return undefined;
  }
  function onChange(e) {
    if (e.target.id === 'fDept') st.dept = e.target.value;
    else if (e.target.id === 'fLoc') st.loc = e.target.value;
    else return;
    render();
  }
  const onInput = debounce(e => {
    if (e.target.id !== 'fQ') return;
    st.q = e.target.value;
    render();
  }, 120);
  const onOver = e => {
    const bar = e.target.closest('.wc-bar');
    if (bar) showPop(bar);
  };
  const onOut = e => {
    if (e.target.closest('.wc-bar')) pop.hidden = true;
  };
  const hidePop = () => {
    pop.hidden = true;
  };
  const onChanged = () => load();

  view.addEventListener('click', onClick);
  view.addEventListener('change', onChange);
  view.addEventListener('input', onInput);
  view.addEventListener('mouseover', onOver);
  view.addEventListener('mouseout', onOut);
  scroll.addEventListener('scroll', hidePop, { passive: true });
  document.addEventListener('uk:changed', onChanged);

  // Wechselt die Fensterbreite zwischen Smartphone und PC, passt sich die Ansicht an (gewählte Ansichten bleiben je Gerät erhalten).
  let observer = null;
  if ('ResizeObserver' in window) {
    observer = new ResizeObserver(() => {
      if (!app.clientWidth) return;
      const phone = isPhone();
      const mode = phone === st.phone && (phone || session.get('uk.calMode')) ? st.mode : pickMode(phone);
      if (phone === st.phone && mode === st.mode) return;
      st.phone = phone;
      st.mode = mode;
      st.jump = true;
      load();
    });
    observer.observe(app);
  }

  await load();

  return () => {
    st.seq++;
    observer?.disconnect();
    document.removeEventListener('uk:changed', onChanged);
    view.removeEventListener('click', onClick);
    view.removeEventListener('change', onChange);
    view.removeEventListener('input', onInput);
    view.removeEventListener('mouseover', onOver);
    view.removeEventListener('mouseout', onOut);
    pop.remove();
  };
}
