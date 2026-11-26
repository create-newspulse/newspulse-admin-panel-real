import axios, { AxiosInstance } from 'axios';
import { rejectOtherReporterTransport, reporterAdminRequest } from './communityReporter/reporterTransport';
import { checkResponse, sessionPhase, stampRequest } from './adminSessionBoundary';

// API base (same-origin only)
// - All frontend requests MUST go through `/admin-api/*` and rely on proxy/rewrites.
// - Direct-to-backend absolute URLs are intentionally not supported here.
const envAny = import.meta.env as any;

function stripTrailingSlashes(s: string) {
  return (s || '').replace(/\/+$/, '');
}

function normalizeLeadingSlash(p: string) {
  const s = (p || '').toString();
  return s.startsWith('/') ? s : `/${s}`;
}

function isAbsoluteHttpUrl(u: string): boolean {
  return /^https?:\/\//i.test(u);
}

function looksLikePlaceholder(u: string): boolean {
  const s = (u || '').toString();
  // Common placeholder patterns used in docs/examples
  return /[<>]/.test(s) || /\bexample\.com\b/i.test(s) || /replace_me|change_me|your-?backend/i.test(s);
}

function isValidApiBase(u: string): boolean {
  const s = (u || '').toString().trim();
  if (!s) return false;
  // Allow relative proxy bases like '/admin-api'
  if (s.startsWith('/')) return true;
  if (!isAbsoluteHttpUrl(s)) return false;
  if (looksLikePlaceholder(s)) return false;
  try {
    // Ensure it parses as a URL
    // eslint-disable-next-line no-new
    new URL(s);
    return true;
  } catch {
    return false;
  }
}

function warnIgnoredDevBackendOriginOnce(raw: string) {
  if (!import.meta.env.DEV || !raw) return;
  try {
    const w: any = typeof window !== 'undefined' ? (window as any) : null;
    if (w && w.__npIgnoredDevBackendOriginWarned) return;
    if (w) w.__npIgnoredDevBackendOriginWarned = true;
    console.warn('[api] Ignoring VITE_BACKEND_ORIGIN in local admin dev. Use VITE_ADMIN_API_TARGET or VITE_DEV_PROXY_TARGET for the Vite proxy; browser requests stay on /admin-api.');
  } catch {
    // ignore
  }
}

let didLogResolvedBase = false;
function logResolvedBaseOnce(base: string) {
  if (!import.meta.env.DEV) return;
  try {
    const w: any = typeof window !== 'undefined' ? (window as any) : null;
    if (w && w.__npApiBaseLogged) return;
    if (w) w.__npApiBaseLogged = true;
  } catch {
    // ignore
  }
  if (didLogResolvedBase) return;
  didLogResolvedBase = true;
  try {
    // eslint-disable-next-line no-console
    console.log('[api] base =', base);
  } catch {
    // ignore
  }
}

export function getApiBase(): string {
  if (import.meta.env.DEV) {
    warnIgnoredDevBackendOriginOnce((envAny.VITE_BACKEND_ORIGIN || '').toString().trim());
  }

  // Prefer the explicit admin proxy base, then fall back to VITE_API_URL.
  // Per repo contract for Vercel: this should be a root-relative path ("/admin-api").
  const raw = (
    envAny.VITE_ADMIN_API_BASE
    || envAny.VITE_ADMIN_API_BASE_URL
    || envAny.VITE_API_URL
    || ''
  ).toString().trim();

  let base = stripTrailingSlashes(raw).replace(/\/api$/i, '');
  if (base && !base.startsWith('/') && !isAbsoluteHttpUrl(base)) {
    base = `/${base}`;
  }

  if (base && isValidApiBase(base)) {
    // In this repo, only the proxy base is supported in-browser.
    if (base === '/admin-api') return '/admin-api';
    if (import.meta.env.DEV) {
      try { console.warn('[api] Ignoring API base (only "/admin-api" is supported):', base); } catch {}
    }
  }

  logResolvedBaseOnce('/admin-api');
  return '/admin-api';
}

function absolutizeForAxios(base: string): string {
  const b = (base || '').toString().trim();
  if (!b) {
    // If caller uses relative URLs, axios still needs an absolute base in browsers.
    try {
      if (typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null') {
        return window.location.origin;
      }
    } catch {}
    return '';
  }
  if (isAbsoluteHttpUrl(b)) return b;
  // Treat non-absolute values as path prefixes under current origin.
  const p = b.startsWith('/') ? b : `/${b}`;
  try {
    if (typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null') {
      return `${window.location.origin}${p}`;
    }
  } catch {}
  return p;
}

function joinBase(base: string, path: string) {
  const b = stripTrailingSlashes(base);
  const p = normalizeLeadingSlash(path);
  return b ? `${b}${p}` : p;
}

export function apiUrl(path: string): string {
  const base = getApiBase();
  const proxyMode = base.startsWith('/') && !base.startsWith('/__np_missing_api_base__');

  const p0 = normalizeLeadingSlash(path);
  // Tolerate callers passing '/api/*'
  let rest = p0;
  if (rest === '/api') rest = '/';
  if (rest.startsWith('/api/')) rest = rest.replace(/^\/api\//, '/');
  rest = rest.replace(/^\/api\/api\//, '/');

  const prefix = proxyMode ? '' : '/api';
  return joinBase(base, `${prefix}${rest}`.replace(/\/\/+/g, '/'));
}

export function adminUrl(path: string): string {
  const base = getApiBase();
  const proxyMode = base.startsWith('/') && !base.startsWith('/__np_missing_api_base__');
  const p0 = normalizeLeadingSlash(path);

  // Accept callers passing either '/admin/*' or '/api/admin/*' or a bare segment like '/me'.
  let rest = p0;
  if (rest === '/api/admin') rest = '/';
  if (rest.startsWith('/api/admin/')) rest = rest.replace(/^\/api\/admin\//, '/');
  if (rest === '/admin') rest = '/';
  if (rest.startsWith('/admin/')) rest = rest.replace(/^\/admin\//, '/');
  if (!rest.startsWith('/')) rest = `/${rest}`;

  const prefix = proxyMode ? '/admin' : '/api/admin';
  const joined = `${prefix}${rest}`.replace(/^\/api\/admin\/api\/admin\//, '/api/admin/');
  return joinBase(base, joined.replace(/\/\/+$/, ''));
}

// Unified token retrieval.
// Single source of truth:
// - localStorage['admin_token']
export function getAuthToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const val = localStorage.getItem('admin_token');
    if (val && String(val).trim()) return String(val).replace(/^Bearer\s+/i, '');
  } catch {}

  // Fallbacks (back-compat): some flows rely on a cookie-set JWT.
  // If the backend expects Bearer auth for writes, using the cookie value as the token
  // keeps requests authenticated without requiring an explicit localStorage token.
  try {
    const legacyKeys = ['np_admin_token', 'np_admin_access_token', 'adminToken'];
    for (const k of legacyKeys) {
      const v = localStorage.getItem(k);
      if (v && String(v).trim()) return String(v).replace(/^Bearer\s+/i, '');
    }
  } catch {}

  try {
    const c = typeof document !== 'undefined' ? String(document.cookie || '') : '';
    const m = c.match(/(?:^|;\s*)np_admin=([^;]+)/);
    if (m && m[1]) {
      const raw = decodeURIComponent(m[1]);
      if (raw && raw.trim()) return raw.replace(/^Bearer\s+/i, '');
    }
  } catch {}

  return null;
}

// Best-effort admin session detection.
// Supports both:
// - Bearer token auth via localStorage['admin_token']
// - Cookie-session auth signaled by localStorage['newsPulseAdminAuth']
export function hasLikelyAdminSession(): boolean {
  if (sessionPhase() !== 'open') return false;
  if (getAuthToken()) return true;
  if (typeof window === 'undefined') return false;

  // Cookie-session support (magic-link / server-set session cookies).
  // If np_admin cookie exists, allow adminFetch/adminJson to attempt requests.
  try {
    const c = typeof document !== 'undefined' ? String(document.cookie || '') : '';
    if (/(^|;\s*)np_admin=/.test(c)) return true;
  } catch {
    // ignore
  }

  try {
    const raw = localStorage.getItem('newsPulseAdminAuth');
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    const ts = typeof parsed?.ts === 'number' ? parsed.ts : null;
    // Match AuthContext's max age (24h) to avoid probing forever.
    if (ts && Date.now() - ts > 24 * 60 * 60 * 1000) return false;
    return true;
  } catch {
    // If storage can't be read, err on the side of trying.
    return true;
  }
}

const INITIAL_BASE = getApiBase();
const INITIAL_PROXY_MODE = INITIAL_BASE.startsWith('/') && !INITIAL_BASE.startsWith('/__np_missing_api_base__');
// IMPORTANT:
// In browsers, URL resolution treats a request URL starting with '/' as root-relative and can
// effectively ignore a baseURL path prefix (like '.../admin-api'). To avoid accidental requests
// hitting 'http://localhost:5173/admin/*', keep axios baseURL at the origin in proxy mode and
// prefix '/admin-api' onto request URLs in the interceptor.
const AXIOS_BASE = INITIAL_PROXY_MODE ? absolutizeForAxios('') : absolutizeForAxios(INITIAL_BASE);

// Extend axios instance with monitorHub helper
export interface ExtendedApi extends AxiosInstance {
  monitorHub: () => Promise<any>;
  revenue: () => Promise<any>;
  revenueExportPdfPath: () => string;
  systemHealth: () => Promise<any>;
  aiActivityLog: () => Promise<any>;
  stats: () => Promise<any>;
  weekly: () => Promise<any>;
  traffic: () => Promise<any>;
  pollsLiveStats: () => Promise<any>;
}

export const api: ExtendedApi = axios.create({
  baseURL: AXIOS_BASE,
  withCredentials: true,
}) as ExtendedApi;

export const ADMIN_API_BASE = adminUrl('/').replace(/\/+$/, '');
export const adminApi = axios.create({
  baseURL: INITIAL_PROXY_MODE ? absolutizeForAxios('') : absolutizeForAxios(INITIAL_BASE),
  withCredentials: true,
});

let missingUrlWarned = false;

// --- Backend-offline circuit breaker ---
// When the dev backend (or proxy target) is down, multiple components can trigger
// repeated network calls. We short-circuit requests for a short cooldown window.
let netBlockedUntil = 0;
const NET_BLOCK_MS = 5000;

function makeOfflineError(): any {
  const e: any = new Error('Backend offline');
  e.code = 'BACKEND_OFFLINE';
  e.isOffline = true;
  return e;
}

function isBackendOfflineError(err: any): boolean {
  const status = err?.response?.status;
  if (status === 502 || status === 504) return true;
  if (status === 0) return true;
  // Axios network errors typically have no response
  if (!err?.response) {
    const msg = String(err?.message || '');
    const code = String(err?.code || '');
    const name = String(err?.name || '');
    if (code === 'ERR_NETWORK') return true;
    if (/network\s*error/i.test(msg)) return true;
    if (/err_connection_refused/i.test(msg)) return true;
    if (/failed\s+to\s+fetch/i.test(msg)) return true;
    if (name === 'TypeError' && /failed\s+to\s+fetch/i.test(msg)) return true;
  }
  return false;
}

function isDbUnavailableError(err: any): boolean {
  const status = err?.response?.status;
  return status === 503;
}

function markDbUnavailable(err?: any) {
  if (!err) return;
  try {
    (err as any).code = 'DB_UNAVAILABLE';
    (err as any).isDbUnavailable = true;
    if (typeof (err as any).message !== 'string' || !(err as any).message.trim()) {
      (err as any).message = 'Database unavailable';
    }
  } catch {}
}

function markBackendOffline(err?: any) {
  netBlockedUntil = Date.now() + NET_BLOCK_MS;
  if (err) {
    try {
      (err as any).isOffline = true;
      (err as any).code = (err as any).code || 'BACKEND_OFFLINE';
      if (typeof (err as any).message === 'string' && (err as any).message.trim()) {
        // keep existing message
      } else {
        (err as any).message = 'Backend offline';
      }
    } catch {}
  }
}

function throwIfBackendOffline() {
  if (Date.now() < netBlockedUntil) throw makeOfflineError();
}

// Normalize path joins so callers can pass '/api/...'
api.interceptors.request.use((cfg) => {
  stampRequest(cfg);
  rejectOtherReporterTransport(cfg.url || '');
  try {
    throwIfBackendOffline();

    // Attach bearer when available (covers protected endpoints called via `api`).
    const token = getAuthToken();
    if (token) {
      cfg.headers = cfg.headers || {};
      const h: any = cfg.headers as any;
      if (!h.Authorization && !h.authorization) {
        h.Authorization = `Bearer ${token}`;
      }

      // In direct (cross-origin) mode, sending cookies is usually unnecessary when
      // we already have a Bearer token, and can cause CORS failures unless the backend
      // explicitly enables credentialed requests.
      if (typeof (cfg as any).withCredentials === 'undefined') {
        (cfg as any).withCredentials = false;
      }
    }

    // Fail fast if a caller accidentally invokes axios without a URL.
    // This otherwise surfaces as: "Failed to construct 'URL': Invalid URL" with (no-url).
    if (cfg.url == null || (typeof cfg.url === 'string' && cfg.url.trim() === '')) {
      if (import.meta.env.DEV && !missingUrlWarned) {
        missingUrlWarned = true;
        try {
          const err = new Error('[api] Missing request url');
          console.error('[api] Missing request url (first occurrence)', {
            method: cfg.method,
            baseURL: cfg.baseURL || api.defaults.baseURL,
          }, err);
        } catch {}
      }
      return Promise.reject(new Error('[api] Missing request url'));
    }

    // Axios browser adapter can throw "Failed to construct 'URL'" if baseURL is relative.
    // Ensure baseURL becomes absolute at request time (even when relying on instance defaults).
    const base0 = (cfg.baseURL || api.defaults.baseURL || '').toString();
    if (base0.startsWith('/')) {
      try {
        if (typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null') {
          cfg.baseURL = `${window.location.origin}${base0}`;
        }
      } catch {}
    }

    let url = (cfg.url || '').toString().trim();

    // If url is absolute (http/https), do not rewrite.
    if (/^https?:\/\//i.test(url)) {
      return cfg;
    }

    // Ensure leading slash for relative paths.
    if (url && !url.startsWith('/')) url = `/${url}`;

    const resolvedBase = getApiBase();
    const proxyMode = resolvedBase.startsWith('/') && !resolvedBase.startsWith('/__np_missing_api_base__');
    if (proxyMode) {
      const proxyPrefix = stripTrailingSlashes(resolvedBase);
      if (proxyPrefix && !url.startsWith(`${proxyPrefix}/`) && url !== proxyPrefix) {
        url = `${proxyPrefix}${url}`;
      }

      // Proxy contract: browser calls /admin-api/* (NO extra /api prefix).
      if (url === `${proxyPrefix}/api`) url = `${proxyPrefix}/`;
      if (url.startsWith(`${proxyPrefix}/api/`)) url = url.replace(new RegExp(`^${proxyPrefix.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')}\\/api\\/`), `${proxyPrefix}/`);
      url = url.replace(new RegExp(`^${proxyPrefix.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')}\\/api\\/api\\/`), `${proxyPrefix}/`);
    } else {
      // Direct contract: browser calls <origin>/api/*.
      if (url && url !== '/api' && !url.startsWith('/api/')) {
        url = `/api${url}`;
      }
      url = url.replace(/^\/api\/api\//, '/api/');
    }

    cfg.url = url;
  } catch {}
  return cfg;
});

// Always normalize backend-offline failures (even outside DEV).
api.interceptors.response.use(
  (res) => { checkResponse(res.config); return res; },
  (err) => {
    checkResponse(err?.config);
    if (isDbUnavailableError(err)) {
      markDbUnavailable(err);
      return Promise.reject(err);
    }
    if (isBackendOfflineError(err)) {
      markBackendOffline(err);
      // Prefer a consistent message for UI.
      try { (err as any).message = 'Backend offline'; } catch {}
    }
    return Promise.reject(err);
  }
);

function pathnameOf(u: unknown): string {
  const s = (u ?? '').toString();
  try {
    if (typeof window !== 'undefined' && window.location?.origin) {
      return new URL(s, window.location.origin).pathname;
    }
  } catch {}
  return s;
}

function shouldLogoutOn401(u: unknown): boolean {
  const p = pathnameOf(u);
  return (
    p === '/api/auth/me'
    || p.startsWith('/api/admin/')
    || p === '/api/admin'
    // proxy-mode adminApi paths
    || p.startsWith('/admin/')
    || p === '/admin'
    || p.startsWith('/admin-api/admin/')
    || p === '/admin-api/admin'
    || p.startsWith('/admin-api/api/admin/')
    || p === '/admin-api/api/admin'
  );
}

// Admin axios instance:
// - Resolves relative paths under /admin/*
// - Always attaches bearer token when present
adminApi.interceptors.request.use((cfg) => {
  stampRequest(cfg);
  const phase = sessionPhase();
  const requestPath = pathnameOf(cfg.url);
  const authAction = /\/(?:login|me)$/.test(requestPath) && phase === 'login';
  const signout = /\/admin\/logout$/.test(requestPath) && (phase === 'logout' || phase === 'uncertain');
  if (phase !== 'open' && !authAction && !signout) throw new DOMException('Account transition in progress', 'AbortError');
  if (reporterAdminRequest(cfg, getAuthToken)) return cfg;
  try {
    throwIfBackendOffline();

    const token = getAuthToken();
    if (token) {
      cfg.headers = cfg.headers || {};
      (cfg.headers as any).Authorization = `Bearer ${token}`;

      if (typeof (cfg as any).withCredentials === 'undefined') {
        (cfg as any).withCredentials = false;
      }
    }

    // Proxy mode uses:   /admin-api/admin/*  (proxy forwards to backend /api/admin/*)
    // Direct mode uses:  <origin>/api/admin/*
    const base = getApiBase();
    const proxyMode = base.startsWith('/') && !base.startsWith('/__np_missing_api_base__');
    const proxyPrefix = proxyMode ? stripTrailingSlashes(base) : '';

    let url = (cfg.url || '').toString().trim();
    if (!url) return cfg;
    if (isAbsoluteHttpUrl(url)) return cfg;
    if (!url.startsWith('/')) url = `/${url}`;

    // Normalize whichever prefix the caller provided into the correct mode.
    // In proxy mode, normalize the path *after* stripping the proxy prefix.
    if (proxyMode) {
      if (proxyPrefix && (url === proxyPrefix || url.startsWith(`${proxyPrefix}/`))) {
        url = url.slice(proxyPrefix.length) || '/';
        if (!url.startsWith('/')) url = `/${url}`;
      }
      // '/api/admin/*' -> '/admin/*' for proxy
      if (url === '/api/admin') url = '/admin';
      if (url.startsWith('/api/admin/')) url = url.replace(/^\/api\/admin\//, '/admin/');
      if (!url.startsWith('/admin/')) url = `/admin${url}`;
      url = url.replace(/^\/admin\/admin\//, '/admin/');

      if (proxyPrefix) {
        url = `${proxyPrefix}${url}`;
      }
    } else {
      // '/admin/*' -> '/api/admin/*' for direct backend
      if (url === '/admin') url = '/api/admin';
      if (url.startsWith('/admin/')) url = url.replace(/^\/admin\//, '/api/admin/');
      if (!url.startsWith('/api/admin/')) url = `/api/admin${url}`;
      url = url.replace(/^\/api\/admin\/api\/admin\//, '/api/admin/');
    }

    // Final sanity collapse
    url = url.replace(/\/+$/, '');
    cfg.url = url;
  } catch {}
  return cfg;
});

// Admin response handling (keeps existing app behavior):
// - 401: clear stored tokens and emit 'np:logout'
// - 403: mark owner-key required and emit 'np:ownerkey-required'
adminApi.interceptors.response.use(
  (res) => { checkResponse(res.config); return res; },
  (error) => {
    checkResponse(error?.config);
    if (isDbUnavailableError(error)) {
      markDbUnavailable(error);
      return Promise.reject(error);
    }
    if (isBackendOfflineError(error)) {
      markBackendOffline(error);
      try { (error as any).message = 'Backend offline'; } catch {}
    }

    const status = error?.response?.status;
    const url = error?.config?.url || error?.response?.config?.url || '';
    const p = pathnameOf(url);

    // Expected auth failures shouldn't look scary in console.
    const isAuthEndpoint = (
      p === '/api/admin/me' || p === '/api/admin/login' ||
      p === '/admin/me' || p === '/admin/login' ||
      p === '/admin-api/admin/me' || p === '/admin-api/admin/login' ||
      p === '/admin-api/api/admin/me' || p === '/admin-api/api/admin/login'
    );
    const isLoginEndpoint = (
      p === '/api/admin/login'
      || p === '/admin/login'
      || p === '/admin-api/admin/login'
      || p === '/admin-api/api/admin/login'
    );

    const hasStoredSessionMarker = (() => {
      try {
        return typeof window !== 'undefined' && !!localStorage.getItem('newsPulseAdminAuth');
      } catch {
        return false;
      }
    })();

    if (status === 401) {
      const isCommunityQueue = typeof url === 'string' && url.includes('/community-reporter/queue');
      // Broadcast a global logout if we had an auth signal to clear.
      // - 401 from cookie-session probes (e.g. /me) is normal when not logged in.
      // - Never broadcast logout for an invalid login attempt.
      // - In cookie-session mode, we may have no token; clear the marker to avoid auth/UI loops.
      const hasToken = !!getAuthToken();
      const hadSessionSignal = hasToken || hasStoredSessionMarker;
      const shouldBroadcast = sessionPhase() === 'open' && hadSessionSignal && shouldLogoutOn401(url) && !isLoginEndpoint && !isAuthEndpoint;

      if (!isCommunityQueue && shouldBroadcast) {
        try {
          localStorage.removeItem('admin_token');
          localStorage.removeItem('newsPulseAdminAuth');
        } catch {}
        try { if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('np:logout')); } catch {}
      }
    }

    if (status === 403) {
      try { (error as any).isOwnerKeyRequired = true; } catch {}
      try { if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('np:ownerkey-required')); } catch {}
    }

    if (import.meta.env.DEV) {
      // Allow callers to suppress expected/handled errors (e.g., legacy fallback probes)
      if (!(error as any)?.config?.skipErrorLog && !(status === 401 && isAuthEndpoint)) {
        try { console.error('[adminApi:err]', status, url, error?.response?.headers?.['content-type']); } catch {}
      }
    }

    return Promise.reject(error);
  }
);

// Stub legacy helpers to avoid undefined method errors; components can feature-detect responses.
api.systemHealth = async () => ({ ok: true, status: 'unknown' });
api.aiActivityLog = async () => ({ ok: true, entries: [] });
api.stats = async () => ({ ok: true, stats: {} });
api.weekly = async () => ({ ok: true, weekly: {} });
api.traffic = async () => ({ ok: true, traffic: {} });

// Cached route availability map to suppress repeated 404 network attempts for optional/admin features.
const routeAvailability: Record<string, boolean> = {};
// In-flight probe promises to prevent duplicate HEAD spam when multiple components mount simultaneously.
const inFlightProbes: Record<string, Promise<boolean>> = {};

async function probeRoute(path: string): Promise<boolean> {
  // Already cached result
  if (routeAvailability[path] !== undefined) return routeAvailability[path];
  // Existing in-flight probe
  if (inFlightProbes[path] !== undefined) return inFlightProbes[path];

  inFlightProbes[path] = (async () => {
    try {
      // Silent HEAD: custom flag to skip error logging in interceptor for expected 404.
      await api.request({ url: path, method: 'HEAD', //@ts-expect-error custom flag
        skipErrorLog: true });
      routeAvailability[path] = true;
    } catch (err: any) {
      const status = err?.response?.status;
      if (status === 404) {
        routeAvailability[path] = false;
      } else {
        // Non-404 => treat as existing so consumer can handle auth/other errors later.
        routeAvailability[path] = true;
      }
    }
    return routeAvailability[path];
  })();

  return inFlightProbes[path];
}

// Dev-only logging for FAILED requests (helps catch wrong base URLs / proxy misses)
if (import.meta.env.DEV) {
  api.interceptors.response.use(
    (res) => res,
    (err) => {
      // Suppress logging for silent probes (HEAD 404 expected for optional routes)
      if ((err as any)?.config?.skipErrorLog) {
        return Promise.reject(err);
      }

      const r = err?.response;
      const cfg = err?.config;
      const status = r?.status;
      const method = String(cfg?.method || '').toUpperCase();
      const url = (cfg?.url || r?.config?.url || '').toString();
      const baseURL = (cfg?.baseURL || r?.config?.baseURL || api.defaults.baseURL || '').toString();
      const ct = (r?.headers?.['content-type'] || '').toString();
      const code = (err as any)?.code;

      // Treat expected auth failures as normal (especially on /login):
      // - GET /admin/me returning 401 when not logged in
      // - POST /admin/login returning 401 for invalid creds
      // These should not show up as scary console errors.
      const isExpectedAuth401 = (() => {
        if (status !== 401) return false;
        try {
          const full = baseURL ? new URL(url, baseURL).toString() : url;
          const p = pathnameOf(full);
          return (
            p === '/api/admin/me'
            || p === '/admin/me'
            || p === '/admin-api/admin/me'
            || p === '/admin-api/api/admin/me'
            || p === '/api/admin/login'
            || p === '/admin/login'
            || p === '/admin-api/admin/login'
            || p === '/admin-api/api/admin/login'
          );
        } catch {
          const s = String(url || '');
          return s.includes('/admin/me') || s.includes('/admin/login');
        }
      })();
      if (isExpectedAuth401) {
        return Promise.reject(err);
      }

      // Best-effort resolved URL for quick diagnosis
      let full = '';
      try {
        full = baseURL ? new URL(url, baseURL).toString() : url;
      } catch {
        full = `${baseURL || ''}${url || ''}`;
      }

      try {
        console.error('[api:err]', status ?? 'NO_RESPONSE', method || '(no-method)', full || '(no-url)', code || '', ct || '');
      } catch {}

      if (/text\/html/i.test(ct)) {
        console.error('[api:err] Received HTML. Proxy/base URL likely misconfigured.');
      }

      return Promise.reject(err);
    }
  );
}

// Dashboard / Monitor Hub stats helper
// Tries modern path first then legacy fallback, normalizes shape.
api.monitorHub = async () => {
  try {
    const res = await adminApi.get('/system/monitor-hub');
    const raw = res.data || {};
    const data = raw.data || raw.stats || raw;
    return {
      ok: raw.ok === true || raw.success === true || !!raw.data || !!raw.stats || true,
      ...data,
      _raw: raw,
      _endpoint: '/system/monitor-hub',
    };
  } catch (err: any) {
    const status = err?.response?.status;
    if (status === 401 || status === 403) {
      return { ok: false, auth: true, status, error: 'unauthorized' };
    }
    return { ok: false, status: status ?? null, error: 'monitor-hub-unavailable' };
  }
};

// Unified settings loader with stub & 404 suppression.
export async function safeSettingsLoad(opts?: { skipProbe?: boolean }) {
  const path = '/settings/load';
  // If security system disabled globally, skip network entirely.
  if (import.meta.env.VITE_SECURITY_SYSTEM_ENABLED === 'false') {
    return { ok: true, lockdown: false, _stub: true };
  }
  // Explicit override (caller wants zero network attempts)
  if (opts?.skipProbe) {
    return { ok: true, lockdown: false, _stub: true };
  }
  const available = await probeRoute(path);
  if (!available) {
    console.warn('[api] settings route missing; returning stub');
    return { ok: true, lockdown: false, _stub: true };
  }
  try {
    const res = await api.get(path);
    const raw = res.data || res || {};
    return { ok: true, ...(raw.data || raw), _endpoint: path };
  } catch (err: any) {
    if (/404/.test(err?.message || '')) {
      console.warn('[api] settings 404 after probe; caching as unavailable');
      routeAvailability[path] = false;
      return { ok: true, lockdown: false, _stub: true };
    }
    throw err;
  }
}

// Live Polls stats (used by LiveNewsPollsPanel) – backend route: GET /api/polls/live-stats
// Provides shape: { success:true, data:{ totalPolls, totalVotes, topPoll:{ question, total } } }
// Normalizes legacy forms if present.
export async function pollsLiveStats() {
  const paths = ['/polls/live-stats'];
  let lastErr: any = null;
  for (const p of paths) {
    try {
      const res = await api.get(p);
      const raw = res.data || {};
      const data = raw.data || raw.stats || raw;
      return {
        success: raw.success === true || raw.ok === true || !!raw.data || !!raw.stats,
        data: {
          totalPolls: Number(data.totalPolls ?? data.activePolls ?? 0),
          totalVotes: Number(data.totalVotes ?? data.votes ?? 0),
          topPoll: data.topPoll || data.top || null,
          _endpoint: p,
        }
      };
    } catch (e:any) {
      lastErr = e;
      continue;
    }
  }
  const status = lastErr?.response?.status;
  return { success:false, error:'polls-live-stats-unavailable', status: status ?? null };
}

// Attach for existing code expecting api.pollsLiveStats()
(api as any).pollsLiveStats = pollsLiveStats;

// --- Revenue helpers (placeholder adaptive) ---
// Attempts multiple possible backend endpoints for revenue summary.
// Normalizes minimal shape expected by RevenuePanel.
api.revenue = async () => {
  const candidates = [
    '/revenue/summary',
    '/revenue'
  ];
  let lastErr: any = null;
  const toNumber = (value: any, fallback = 0) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  };
  const recordsCount = (data: any, raw: any) => {
    const explicit = data.revenueRecords ?? data.recordCount ?? data.recordsCount ?? data.totalRecords ?? data.count;
    if (explicit !== undefined && explicit !== null) return toNumber(explicit);
    if (Array.isArray(data.records)) return data.records.length;
    if (Array.isArray(data.revenueRecords)) return data.revenueRecords.length;
    if (Array.isArray(raw.records)) return raw.records.length;
    return 0;
  };
  for (const p of candidates) {
    try {
      const res = await api.get(p);
      const raw = res.data || {};
      // Unwrap common wrappers
      const data = raw.data || raw.revenue || raw;
      const adSense = toNumber(data.adsense ?? data.googleAdsense);
      const affiliates = toNumber(data.affiliates ?? data.affiliate);
      const sponsors = toNumber(data.sponsors ?? data.sponsor);
      const total = toNumber(data.total ?? data.totalRevenue, adSense + affiliates + sponsors);
      const paidAmount = toNumber(data.paidAmount ?? data.paid ?? data.receivedAmount ?? data.collectedAmount);
      const out = {
        adsense: adSense,
        affiliates,
        sponsors,
        total,
        totalRevenue: total,
        paidAmount,
        outstandingAmount: toNumber(data.outstandingAmount ?? data.outstanding ?? data.pendingAmount ?? data.dueAmount, Math.max(total - paidAmount, 0)),
        revenueRecords: recordsCount(data, raw),
        lastUpdated: data.lastUpdated || raw.lastUpdated || null
      };
      return out;
    } catch (e:any) {
      lastErr = e;
      const status = e?.response?.status;
      // Stop early if unauthorized
      if (status === 401 || status === 403) break;
      continue;
    }
  }
  // Surface a unified error shape so UI can show message
  return { error: 'revenue-unavailable', status: lastErr?.response?.status || null };
};

// Returns an export PDF endpoint (first existing candidate) without calling it.
api.revenueExportPdfPath = () => {
  const override = (import.meta.env.VITE_REVENUE_EXPORT_PATH || '').trim();
  if (override) return api.defaults.baseURL + override.replace(/^\//,'/');
  // Provide a deterministic primary path; backend should implement one of these.
  const candidates = [
    '/revenue/export/pdf',
    '/revenue/export'
  ];
  // Just return first; UI will navigate and backend should respond or 404.
  return api.defaults.baseURL + candidates[0];
};

export function setAuthToken(token: string | null) {
  if (token) {
    api.defaults.headers.common['Authorization'] = `Bearer ${token}`;
    adminApi.defaults.headers.common['Authorization'] = `Bearer ${token}`;
    try { localStorage.setItem('admin_token', token); } catch {}
  } else {
    delete api.defaults.headers.common['Authorization'];
    delete adminApi.defaults.headers.common['Authorization'];
    try { localStorage.removeItem('admin_token'); } catch {}
  }
}

// Dev visibility of resolved base
try { console.info('[api] VITE_API_URL =', getApiBase()); } catch {}

export default api;
