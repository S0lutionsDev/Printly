let csrfTokenCache = '';

function readCsrfCookie() {
  if (typeof document === 'undefined') return '';
  const pairs = document.cookie ? document.cookie.split(';') : [];
  for (const part of pairs) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === '__Host-sa_csrf' || key === 'sa_csrf') {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return '';
}

export function setCsrfToken(token) {
  if (token) csrfTokenCache = token;
}

export function getCsrfToken() {
  return readCsrfCookie() || csrfTokenCache || '';
}

export async function saFetch(path, options = {}) {
  const url = path.startsWith('/api/') ? path : `/api/superadmin${path}`;
  const method = (options.method || 'GET').toUpperCase();
  const headers = new Headers(options.headers || {});

  if (options.body && !(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    const csrf = getCsrfToken();
    if (csrf) headers.set('X-CSRF-Token', csrf);
  }

  const res = await fetch(url, {
    ...options,
    method,
    headers,
    credentials: 'same-origin',
  });

  const data = await res.json().catch(() => ({}));
  if (data?.csrf_token) {
    setCsrfToken(data.csrf_token);
  }

  if (!res.ok) {
    let msg = 'Error en operación de superadmin';
    let codigo = null;
    if (typeof data?.detail === 'string') {
      msg = data.detail;
    } else if (data?.detail && typeof data.detail === 'object' && !Array.isArray(data.detail)) {
      msg = data.detail.mensaje || msg;
      codigo = data.detail.codigo || null;
    } else if (Array.isArray(data?.detail)) {
      msg = data.detail.map((d) => d.msg).join(', ');
    }
    const err = new Error(msg);
    err.status = res.status;
    err.codigo = codigo;
    throw err;
  }

  return data;
}
