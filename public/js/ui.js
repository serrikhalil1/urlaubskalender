// Gemeinsame Bausteine der Oberfläche: sicheres HTML, Symbole, Dialoge, Rückmeldungen.

// ---------- Sicheres HTML ----------
// html`…` maskiert alle eingesetzten Werte. Nur Ergebnisse von html`…`, raw() und icon() werden unverändert übernommen.
class Safe {
  constructor(text) {
    this.text = text;
  }
  toString() {
    return this.text;
  }
}
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ESC[c]);
export const raw = text => new Safe(String(text));

function piece(value) {
  if (value instanceof Safe) return value.text;
  if (Array.isArray(value)) return value.map(piece).join('');
  if (value == null || value === false || value === true) return '';
  return esc(value);
}

export function html(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += piece(values[i]) + strings[i + 1];
  return new Safe(out);
}

/**
 * Setzt den Inhalt eines Elements. Stilangaben stehen als data-Attribute im HTML und werden hier über
 * die Stil-Schnittstelle gesetzt, damit die Seite ohne eingebettete Stilangaben auskommt (Sicherheitsrichtlinie).
 */
export function setHTML(el, content) {
  el.innerHTML = content instanceof Safe ? content.text : piece(content);
  applyData(el);
  return el;
}

export function applyData(root) {
  for (const el of root.querySelectorAll('[data-gc]')) el.style.gridColumn = el.dataset.gc;
  for (const el of root.querySelectorAll('[data-flex]')) el.style.flex = el.dataset.flex;
  for (const el of root.querySelectorAll('[data-bg]')) el.style.background = el.dataset.bg;
}

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

// ---------- Symbole ----------
const ICON = {
  cal: '<rect x="3" y="5" width="18" height="16" rx="2.5"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-7 8-7s8 3 8 7"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6M16 4.6a3.5 3.5 0 010 6.8M18 14.3c2.1.7 3.5 2.6 3.5 5.7"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  left: '<path d="M15 6l-6 6 6 6"/>',
  right: '<path d="M9 6l6 6-6 6"/>',
  down: '<path d="M6 9l6 6 6-6"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8 8 0 019.5 4a8 8 0 1010.5 10.5z"/>',
  dl: '<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>',
  up: '<path d="M12 16V5M7 9l5-5 5 5M5 20h14"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 018 0v3"/>',
  eye: '<path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="2.8"/>',
  eyeoff: '<path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><path d="M4 4l16 16"/>',
  warn: '<path d="M12 4l9.5 16h-19L12 4z"/><path d="M12 10v4.5M12 17.4v.2"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.4v.2"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 00-2-2H6a2 2 0 00-2 2v8a2 2 0 002 2h2"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  pen: '<path d="M4 20l4-1 11-11-3-3L5 16l-1 4z"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3.3 3 14.7 0 18M12 3c-3 3.3-3 14.7 0 18"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  img: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="9" cy="10" r="1.8"/><path d="M4 18l5-5 4 4 3-3 4 4"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M4 7l8 6 8-6"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M16 7l3 3"/>',
  pin: '<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0113 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/>',
  list: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>',
  logout: '<path d="M15 4h3a2 2 0 012 2v12a2 2 0 01-2 2h-3M10 16l4-4-4-4M14 12H4"/>',
  link: '<path d="M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1"/>'
};

export function icon(name, size = 16) {
  return new Safe(
    `<svg viewBox="0 0 24 24" width="${Number(size)}" height="${Number(size)}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[name] || ''}</svg>`
  );
}

// ---------- Kleine Helfer ----------
export const initials = (first, last) => `${(first || '').trim()[0] || ''}${(last || '').trim()[0] || ''}`.toUpperCase() || '?';
export const fullName = p => `${p.firstName} ${p.lastName}`.trim();
export const shortName = p => (p.lastName ? `${p.firstName} ${p.lastName[0]}.` : p.firstName);

export function debounce(fn, ms) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

/** Setzt in einer Schaltergruppe (Segment) genau eine Schaltfläche als gedrückt. */
export function pressOnly(group, value) {
  for (const b of group.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.v === String(value)));
}

/** Schreibt Text in die Zwischenablage; liefert false, wenn der Browser das nicht erlaubt. */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Ohne HTTPS (z. B. Aufruf über eine lokale http-Adresse) sperrt der Browser die Zwischenablage-Schnittstelle.
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
    const active = document.activeElement;
    (active?.closest?.('dialog') || document.body).appendChild(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    area.remove();
    active?.focus?.();
    return ok;
  }
}

// ---------- Rückmeldung am unteren Rand ----------
let toastTimer = null;
export function toast(message, { error = false } = {}) {
  const root = $('#app');
  let el = $('#toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.setAttribute('role', 'status');
    root.appendChild(el);
  }
  el.className = `uk-toast${error ? ' err' : ''}`;
  setHTML(el, html`${icon(error ? 'warn' : 'check', 16)}<span>${message}</span>`);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, error ? 7000 : 4500);
}

// ---------- Dialoge ----------
const openModals = [];

/**
 * Öffnet einen Dialog. content: html`…` für das Dialogfenster (Klasse uk-dlg).
 * Liefert { el, close }. Schließt bei Klick auf den Hintergrund, Escape oder Elemente mit data-close.
 */
export function openModal(content, { size = '', onClose = null, dismissible = true } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'uk-modal';
  setHTML(wrap, html`<div class="uk-dlg ${size}" role="dialog" aria-modal="true">${content}</div>`);
  const previous = document.activeElement;
  const modal = {
    el: wrap.firstElementChild,
    close(result) {
      const idx = openModals.indexOf(modal);
      if (idx < 0) return;
      openModals.splice(idx, 1);
      wrap.remove();
      if (previous && document.contains(previous)) previous.focus?.();
      onClose?.(result);
    }
  };
  wrap.addEventListener('mousedown', e => {
    if (e.target === wrap && dismissible) modal.close();
  });
  wrap.addEventListener('click', e => {
    if (e.target.closest('[data-close]')) modal.close();
  });
  $('#app').appendChild(wrap);
  openModals.push(modal);
  const first = wrap.querySelector('[autofocus], input:not([type=hidden]), select, textarea, button.primary');
  first?.focus?.();
  return modal;
}

document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && openModals.length) {
    e.preventDefault();
    openModals[openModals.length - 1].close();
  }
});

// Schalter mit data-sw halten nur ihren Zustand; gelesen wird er beim Speichern des Formulars.
document.addEventListener('click', e => {
  const toggle = e.target.closest('.switch[data-sw]');
  if (toggle) toggle.setAttribute('aria-checked', String(toggle.getAttribute('aria-checked') !== 'true'));
});

export const closeAllModals = () => {
  for (const m of [...openModals]) m.close();
};

/** Rückfrage mit zwei Schaltflächen. Liefert true bei Bestätigung. */
export function confirmDialog({ title, text, confirmLabel, cancelLabel, danger = false }) {
  return new Promise(resolve => {
    let answered = false;
    const modal = openModal(
      html`<div class="uk-dlg-h"><h2>${title}</h2></div>
        <div class="uk-dlg-b"><p class="uk-hint">${text}</p></div>
        <div class="uk-dlg-f"><button class="uk-btn" data-close>${cancelLabel}</button><button class="uk-btn primary ${danger ? 'danger-fill' : ''}" data-ok>${confirmLabel}</button></div>`,
      { size: 'sm', onClose: () => !answered && resolve(false) }
    );
    modal.el.querySelector('[data-ok]').addEventListener('click', () => {
      answered = true;
      modal.close();
      resolve(true);
    });
  });
}

/** Sperrt eine Schaltfläche, solange eine Aktion läuft (verhindert doppeltes Absenden). */
export async function busy(button, fn) {
  if (button.disabled) return undefined;
  button.disabled = true;
  try {
    return await fn();
  } finally {
    button.disabled = false;
  }
}

// ---------- Farben ----------
/** Wählt Schwarz oder Weiß als Schriftfarbe auf einer Fläche in der gegebenen Farbe (#RRGGBB). */
export function onColor(hex) {
  const n = parseInt(hex.slice(1), 16);
  const lin = v => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const lum = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return (lum + 0.05) / 0.05 > 1.05 / (lum + 0.05) ? '#111827' : '#FFFFFF';
}
