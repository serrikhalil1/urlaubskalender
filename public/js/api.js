// Zugriff auf die Server-Schnittstelle.
import { t, has } from './i18n.js';

export class ApiError extends Error {
  constructor(status, code, details) {
    super(code);
    this.status = status;
    this.code = code;
    this.details = details || {};
  }
}

let onUnauthorized = null;
export const setUnauthorizedHandler = fn => {
  onUnauthorized = fn;
};

async function request(method, path, body, { quiet401 = false } = {}) {
  const init = { method, headers: {}, credentials: 'same-origin' };
  if (body instanceof Blob) {
    init.body = body;
    init.headers['Content-Type'] = body.type;
  } else if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers['Content-Type'] = 'application/json';
  }
  let res;
  try {
    res = await fetch(`/api${path}`, init);
  } catch {
    throw new ApiError(0, 'network');
  }
  const isJson = (res.headers.get('content-type') || '').includes('application/json');
  const data = isJson ? await res.json().catch(() => null) : null;
  if (!res.ok) {
    if (res.status === 401 && !quiet401) onUnauthorized?.();
    throw new ApiError(res.status, data?.error?.code || `http_${res.status}`, data?.error?.details);
  }
  return data;
}

export const api = {
  get: (path, opts) => request('GET', path, undefined, opts),
  post: (path, body = {}, opts) => request('POST', path, body, opts),
  patch: (path, body = {}, opts) => request('PATCH', path, body, opts),
  put: (path, body = {}, opts) => request('PUT', path, body, opts),
  del: (path, opts) => request('DELETE', path, undefined, opts)
};

/** Verständlicher Text zu einem Fehler der Schnittstelle. */
export function errorText(err) {
  if (!(err instanceof ApiError)) return t('error.unexpected');
  const key = `error.${err.code}`;
  if (has(key)) return t(key, err.details);
  return err.status >= 500 ? t('error.server') : t('error.unexpected');
}
