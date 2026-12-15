// Gemeinsamer Zustand der Oberfläche.
export const S = {
  pub: null, // öffentliche Angaben: Name, Akzentfarbe, Anmeldewege
  me: null, // angemeldeter Benutzer
  today: null,
  departments: [],
  locations: [],
  states: {},
  mail: false
};

export const isManager = () => Boolean(S.me && (S.me.isAdmin || S.me.led.length > 0));
export const manages = departmentId => Boolean(S.me && (S.me.isAdmin || (departmentId != null && S.me.led.includes(departmentId))));
export const deptName = id => S.departments.find(d => d.id === id)?.name ?? null;
export const locName = id => S.locations.find(l => l.id === id)?.name ?? null;

/** Meldet allen Ansichten, dass sich Abwesenheiten oder Stammdaten geändert haben. */
export const dataChanged = () => document.dispatchEvent(new CustomEvent('uk:changed'));
