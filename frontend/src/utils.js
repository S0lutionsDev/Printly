export function getApiBaseUrl() {
  const envUrl = import.meta.env.VITE_API_URL;
  if (typeof window !== 'undefined' && window.location) {
    const hostname = window.location.hostname;
    // Si se accede desde otra máquina en la red local (ej. 192.168.x.x) y VITE_API_URL
    // apunta a localhost o no está configurado, usar automáticamente el mismo host en puerto 8000
    if (hostname !== 'localhost' && hostname !== '127.0.0.1') {
      if (!envUrl || envUrl.includes('localhost') || envUrl.includes('127.0.0.1')) {
        return `${window.location.protocol}//${hostname}:8000`;
      }
    }
  }
  return (envUrl || 'http://localhost:8000').replace(/\/$/, '');
}

export const API_BASE_URL = getApiBaseUrl();

export function isLocalAccessHost() {
  if (typeof window === 'undefined' || !window.location) return false;
  const host = window.location.hostname.toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || /^(\d{1,3}\.){3}\d{1,3}$/.test(host);
}

export function getTenantSubdomain() {
  if (typeof window === 'undefined' || !window.location) return 'demo';
  const host = window.location.hostname.toLowerCase();
  if (isLocalAccessHost()) {
    const params = new URLSearchParams(window.location.search);
    const paramSub = (params.get('tenant') || '').trim().toLowerCase();
    const prevSub = sessionStorage.getItem('printly_dev_tenant') || 'demo';
    if (paramSub && /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/.test(paramSub)) {
      if (paramSub !== prevSub) {
        sessionStorage.setItem('printly_dev_tenant', paramSub);
        localStorage.removeItem('token');
      }
      return paramSub;
    }
    return prevSub;
  }
  const parts = host.split('.');
  if (parts.length >= 3 && isNaN(parts[0])) {
    return parts[0].toLowerCase();
  }
  return 'demo';
}

export function getBaseDomain() {
  if (typeof window !== 'undefined' && window.location) {
    const host = window.location.hostname.toLowerCase();
    if (host === 'printgo.com.ar' || host.endsWith('.printgo.com.ar')) {
      return 'printgo.com.ar';
    }
    if (host === 'printly.ar' || host.endsWith('.printly.ar')) {
      return 'printly.ar';
    }
  }
  return (import.meta.env.VITE_BASE_DOMAIN || 'printgo.com.ar').toLowerCase();
}

export function getBrandName() {
  const base = getBaseDomain();
  return base.includes('printgo') ? 'PrintGo' : 'Printly';
}

export function isLandingHost() {
  if (typeof window === 'undefined' || !window.location) return false;
  const params = new URLSearchParams(window.location.search);
  if (params.get('landing') === '1' || window.location.pathname === '/landing') {
    return true;
  }
  const host = window.location.hostname.toLowerCase();
  const envBase = (import.meta.env.VITE_BASE_DOMAIN || '').toLowerCase();
  const apexHosts = new Set([
    'printgo.com.ar',
    'www.printgo.com.ar',
    'printly.ar',
    'www.printly.ar',
  ]);
  if (envBase) {
    apexHosts.add(envBase);
    apexHosts.add(`www.${envBase}`);
  }
  return apexHosts.has(host);
}

export function getTenantUrl(subdominio) {
  if (isLocalAccessHost()) {
    return `${window.location.origin}/?tenant=${encodeURIComponent(subdominio)}`;
  }
  return `https://${subdominio}.${getBaseDomain()}`;
}

export function toLocalActivationUrl(enlace, subdominio) {
  if (!enlace || !isLocalAccessHost()) return enlace;
  const idx = enlace.indexOf('/activar/');
  if (idx === -1) return enlace;
  const pathPart = enlace.slice(idx);
  const sep = subdominio ? `?tenant=${encodeURIComponent(subdominio)}` : '';
  return `${window.location.origin}${pathPart}${sep}`;
}

export function getTenantHost() {
  if (typeof window !== 'undefined' && window.location) {
    return window.location.host;
  }
  return `demo.${getBaseDomain()}`;
}

export function getApiUrl(endpoint) {
  if (endpoint.startsWith('http://') || endpoint.startsWith('https://')) {
    return endpoint;
  }
  const cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  let baseUrl = getApiBaseUrl().replace(/\/$/, '');

  // Evitar duplicar /api si baseUrl ya lo incluye y cleanEndpoint también (ej: /api/api/...)
  if (baseUrl.endsWith('/api') && cleanEndpoint.startsWith('/api')) {
    baseUrl = baseUrl.slice(0, -4);
  }

  if (!baseUrl) {
    return cleanEndpoint;
  }

  return `${baseUrl}${cleanEndpoint}`;
}

export async function apiFetch(url, options = {}) {
  const fullUrl = getApiUrl(url);
  const headers = new Headers(options.headers || {});

  headers.set('X-Tenant-Subdomain', getTenantSubdomain());

  const token = localStorage.getItem('token');
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  return fetch(fullUrl, {
    ...options,
    headers
  });
}

export function formatCargoRegla(modo, precio) {
  const num = Number(precio || 0);
  if (!modo || modo === 'sin_cargo' || num === 0) return '';
  if (modo === 'multiplicador') return `×${num}`;
  const fmtVal = '$' + num.toLocaleString('es-AR', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  if (modo === 'por_pagina') return `+${fmtVal}/pág`;
  if (modo === 'por_copia') return `+${fmtVal}/copia`;
  if (modo === 'por_archivo') return `+${fmtVal}`;
  return `+${fmtVal}`;
}

export function formatOpcionElegida(op) {
  if (!op || !op.nombre) return '';
  const valStr = op.tipo === 'checkbox' ? 'Sí' : String(op.valor);
  const cargo = Number(op.cargo_total || 0);
  const cargoTxt = cargo > 0
    ? ` (+$${cargo.toLocaleString('es-AR', { minimumFractionDigits: 0, maximumFractionDigits: 2 })})`
    : '';
  return op.tipo === 'checkbox'
    ? `${op.nombre}${cargoTxt}`
    : `${op.nombre}: ${valStr}${cargoTxt}`;
}
