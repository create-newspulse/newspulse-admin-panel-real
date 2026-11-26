import React, { createContext, useContext, useState, useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { setAuthToken } from '@/lib/api';
import { adminApi } from '@/lib/adminApi';
import { hasLikelyAdminSession } from '@/lib/api';
import { ADMIN_API_BASE } from '@/lib/http/adminFetch';
import { clearAdminEffectiveAccessCache } from '@/hooks/useAdminEffectiveAccess';
import { clearAdminFeatureVisibilityCache } from '@/hooks/useAdminFeatureVisibility';
import { useQueryClient } from '@tanstack/react-query';
import { clearOwnerUnlockToken } from '@/lib/http';
import { useOwnerKeyStore } from '@/lib/ownerKeyStore';
import { useAuth as useLegacyAuth, useAuthZ } from '@/store/auth';
import { boundaryKey, checkSession, credentialWrite, moveSession, serializeLogout, sessionPhase, sessionStamp, subscribeSession } from '@/lib/adminSessionBoundary';

type User = { id: string; _id?: string; email: string; name?: string; role?: string; avatar?: string; bio?: string; [key: string]: any };

function normalizeAuthUser(raw: any, fallback?: Partial<User>): User {
  const source = raw || {};
  return {
    ...source,
    id: String(source.id || source._id || fallback?.id || ''),
    _id: String(source._id || source.id || fallback?._id || ''),
    email: String(source.email || fallback?.email || ''),
    name: String(source.name || fallback?.name || ''),
    role: String(source.role || fallback?.role || ''),
  };
}

function authUserFromResponse(raw: any): User | null {
  const source = raw?.user || raw?.admin || raw?.data?.user || raw?.data?.admin || raw?.data || raw;
  if (!source || typeof source !== 'object') return null;
  if (raw?.ok === false || raw?.success === false || raw?.data?.ok === false || raw?.data?.success === false) return null;
  const id = source.id ?? source._id;
  if (typeof id !== 'string' || !id.trim() || (source.id != null && source._id != null && source.id !== source._id)
    || typeof source.role !== 'string' || !source.role.trim()) return null;
  return normalizeAuthUser(source);
}

export interface AuthContextValue {
  user: User | null;
  token: string | null;
  isAuthenticated: boolean; // derived from token OR user
  isFounder: boolean;
  isLoading: boolean; // network/loading state for login actions
  isReady: boolean; // localStorage hydration complete
  isRestoring: boolean; // true while calling session restore endpoint
  isSessionResolved: boolean; // initial session restore has completed or no session exists
  restoreSession: (opts?: { force?: boolean; allowOnAuthPage?: boolean }) => Promise<boolean>;
  login: (email: string, password: string) => Promise<boolean>;
  logout: (reason?: string) => void;
  signoutState: 'pending' | 'uncertain' | null;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);
const STORAGE_KEY = 'newsPulseAdminAuth';
const AUTH_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const SESSION_RESTORE_TIMEOUT_MS = 10_000;
const SESSION_ENDPOINT = '/me';
const LOGIN_PATH = `${ADMIN_API_BASE}/admin/login`;

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const [user, setUser] = useState<User | null>(null);
  const [token, setTokenState] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isReady, setIsReady] = useState(false); // hydration flag
  const [isRestoring, setIsRestoring] = useState(false);
  const [isSessionResolved, setIsSessionResolved] = useState(false);
  const [isSessionRejected, setIsSessionRejected] = useState(false);
  const stamp = useSyncExternalStore(subscribeSession, sessionStamp, sessionStamp);
  const phase = sessionPhase(stamp);
  const verifiedStamp = useRef('');
  const manualPending = useRef(false);

  const bootstrapStartedAtRef = useRef(typeof performance !== 'undefined' ? performance.now() : 0);
  // Resolve relative to admin base; avoid double /api/admin

  // Consider cookie-session success (no token) as authenticated if we have user
  // Auth considered valid if we have a token OR a likely restorable cookie-session.
  // Do NOT treat a cached localStorage user stub as authenticated by itself.
  const likelySession = hasLikelyAdminSession();
  // A /me rejection is authoritative. A stale cookie may remain browser-visible
  // after the backend has rejected it, so it must not keep the shell pending.
  const isAuthenticated = phase === 'open' && !isSessionRejected && (!!token || likelySession || !!user?.role);
  const role = (user?.role || '').toLowerCase();
  const isFounder = role === 'founder';

  const isAuthPage = ['/login', '/admin/login', '/employee/login'].some((p) => {
    return location.pathname === p || location.pathname.startsWith(`${p}/`);
  });

  const clearTab = useCallback(() => {
    queryClient.clear();
    clearOwnerUnlockToken();
    useOwnerKeyStore.getState().lock();
    useLegacyAuth.getState().clear();
    useAuthZ.getState().setUser(null);
    useAuthZ.getState().setToken(null);
    clearAdminEffectiveAccessCache();
    clearAdminFeatureVisibilityCache();
    verifiedStamp.current = '';
    setTokenState(null);
    setUser(null);
    setIsSessionRejected(true);
    try {
      Object.keys(sessionStorage).filter(key => key.startsWith('cr:') || key === 'np_admin_password_changed').forEach(key => sessionStorage.removeItem(key));
    } catch { /* storage may be disabled */ }
  }, [queryClient]);

  const clearAuthSession = useCallback(() => {
    clearTab();
    setAuthToken(null);
    try { localStorage.removeItem(STORAGE_KEY); } catch {}
    try { localStorage.removeItem('admin_token'); } catch {}
    try { localStorage.removeItem('admin_refresh_token'); } catch {}
    try { localStorage.removeItem('np_admin_token'); } catch {}
    try { localStorage.removeItem('np_admin_access_token'); } catch {}
    try { localStorage.removeItem('np_token'); } catch {}
    try { localStorage.removeItem('adminToken'); } catch {}
    try {
      Object.keys(localStorage).filter(key => key.startsWith('np:dpdp-founder-review:')).forEach(key => localStorage.removeItem(key));
    } catch {}
  }, [clearTab]);

  // Dev-only logging to debug role-gating issues
  useEffect(() => {
    if (import.meta.env.DEV) {
      // eslint-disable-next-line no-console
      console.log('auth user role:', user?.role);
    }
  }, [user?.role]);

  // Per Vercel contract: use the proxy base and hit POST ${ADMIN_API_BASE}/admin/login
  // so the rewrite can forward to backend /api/admin/login.

  const login = useCallback(async (email: string, password: string): Promise<boolean> => {
    if (manualPending.current || ['logout', 'uncertain'].includes(sessionPhase())) return false;
    if (verifiedStamp.current === sessionStamp() && user?.role) throw new Error('Sign out of the current account first.');
    const ticket = moveSession('login');
    if (sessionPhase(ticket) !== 'login') throw new Error('Secure sign-in is unavailable.');
    setIsLoading(true);
    setIsRestoring(false);
    setIsSessionResolved(false);
    clearAuthSession();
    let completedStamp = '';
    const trimmedEmail = email.trim();
    if (import.meta.env.DEV) {
      console.log('[Auth] login request', {
        baseURL: adminApi.defaults.baseURL,
        path: LOGIN_PATH,
      });
    }
    try {
      return await credentialWrite(ticket, async () => {
        const res = await adminApi.request({
          url: LOGIN_PATH, method: 'POST', headers: { 'Content-Type': 'application/json' },
          data: { email: trimmedEmail, password }, withCredentials: true, timeout: SESSION_RESTORE_TIMEOUT_MS,
        });
        checkSession(ticket);
        const data = res.data ?? {};
        const issued = authUserFromResponse(data);
        if (!issued) return false;
        const tokenVal = data.token || data.accessToken;
        const refreshTokenVal = data.refreshToken || data.data?.refreshToken;
        const normalized = typeof tokenVal === 'string' ? tokenVal.replace(/^Bearer\s+/i, '') : null;
        const me = await adminApi.get(SESSION_ENDPOINT, {
          withCredentials: true,
          ...(normalized ? { headers: { Authorization: `Bearer ${normalized}` } } : {}),
          timeout: SESSION_RESTORE_TIMEOUT_MS,
          // @ts-expect-error custom flag (suppresses noisy DEV logging)
          skipErrorLog: true,
        });
        const rawMe = me.data || {};
        checkSession(ticket);
        const refreshed = authUserFromResponse(rawMe);
        if (!refreshed || issued.id !== refreshed.id || issued.role !== refreshed.role) return false;
        setAuthToken(normalized);
        setTokenState(normalized);
        if (normalized) localStorage.setItem('admin_token', normalized);
        if (typeof refreshTokenVal === 'string') localStorage.setItem('admin_refresh_token', refreshTokenVal.replace(/^Bearer\s+/i, ''));
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ ts: Date.now() }));
        clearAdminEffectiveAccessCache();
        clearAdminFeatureVisibilityCache();
        completedStamp = verifiedStamp.current = moveSession('open');
        if (sessionPhase(completedStamp) !== 'open') { clearAuthSession(); return false; }
        setIsSessionRejected(false);
        setUser(refreshed);
        return true;
      });
    } catch (err: any) {
      if (ticket !== sessionStamp()) return false;
      const status = err?.response?.status;
      const offline =
        err?.isOffline === true ||
        err?.code === 'BACKEND_OFFLINE' ||
        (!err?.response && !status && (/network\s*error/i.test(String(err?.message || '')) || /err_connection_refused/i.test(String(err?.message || ''))));
      const msg = offline ? 'Backend offline' : status === 429
        ? 'Too many login attempts. Please try again later.'
        : 'Login failed. Please try again.';
      // Invalid credentials -> keep UX calm and let login page show a friendly message.
      if (status === 401) {
        if (import.meta.env.DEV) {
          console.debug('[Auth] Login rejected (401)', { baseURL: adminApi.defaults.baseURL, path: LOGIN_PATH });
        }
        return false;
      }

      if (import.meta.env.DEV) {
        console.error('[Auth] Login error', {
          status,
          baseURL: adminApi.defaults.baseURL,
          path: LOGIN_PATH,
        });
      }

      if (typeof status === 'number' && status >= 500) {
        const e = new Error(msg);
        (e as any).status = status;
        throw e;
      }

      // Network / unexpected errors: allow UI to show a clearer message.
      const e = new Error(msg || (offline ? 'Backend offline' : 'Network error - could not reach login API'));
      (e as any).status = status;
      if (offline) {
        (e as any).isOffline = true;
        (e as any).code = (e as any).code || 'BACKEND_OFFLINE';
      }
      throw e;
    } finally {
      if (ticket === sessionStamp()) {
        clearAuthSession();
        moveSession('signed-out');
        setIsLoading(false);
        setIsSessionResolved(true);
      } else if (completedStamp === sessionStamp()) {
        setIsLoading(false);
        setIsSessionResolved(true);
      }
    }
  }, [clearAuthSession, user?.role]);

  const rejectSession = useCallback(() => {
    moveSession('signed-out');
    clearAuthSession();
    setIsLoading(false);
    setIsRestoring(false);
    setIsSessionResolved(true);
    navigate('/login', { replace: true });
  }, [clearAuthSession, navigate]);

  const logout = useCallback(async () => {
    if (manualPending.current) return;
    manualPending.current = true;
    let originalBearer = token;
    try { originalBearer = localStorage.getItem('admin_token') || token; } catch { /* cookie-only sign-out is supported */ }
    const ticket = moveSession('logout');
    clearAuthSession();
    setIsLoading(false);
    setIsRestoring(false);
    setIsSessionResolved(true);
    navigate('/login', { replace: true });
    try {
      await serializeLogout(ticket, async useBearer => {
        const receipt = await adminApi.request({
          method: 'POST', url: `${ADMIN_API_BASE}/admin/logout`, withCredentials: true, timeout: SESSION_RESTORE_TIMEOUT_MS,
          headers: useBearer && originalBearer ? { Authorization: `Bearer ${originalBearer}` } : {},
        });
        if (receipt.status !== 200 || receipt.data?.ok !== true || receipt.data?.success === false) throw new Error('Unconfirmed logout');
      });
      if (ticket === sessionStamp()) moveSession('signed-out');
    } catch {
      if (ticket === sessionStamp()) moveSession('uncertain');
    } finally { manualPending.current = false; }
  }, [clearAuthSession, navigate, token]);

  // Hydrate from localStorage once on mount
  useEffect(() => {
    if (import.meta.env.DEV) console.debug('[Auth] hydration start');
    try {
      if (sessionPhase() !== 'open') { setIsSessionResolved(true); return; }
      // Single source of truth: admin_token
      // Migration: if admin_token missing, adopt from legacy keys once.
      try {
        const current = localStorage.getItem('admin_token');
        const legacy =
          localStorage.getItem('np_token') ||
          localStorage.getItem('np_admin_access_token') ||
          localStorage.getItem('np_admin_token') ||
          localStorage.getItem('adminToken');
        const use = (current && String(current).trim()) ? current : legacy;
        if (use && String(use).trim()) {
          const normalized = String(use).replace(/^Bearer\s+/i, '');
          setTokenState(normalized);
          setAuthToken(normalized);
          try { localStorage.setItem('admin_token', normalized); } catch {}
          // wipe legacy keys to enforce single-key behavior going forward
          try { localStorage.removeItem('np_token'); } catch {}
          try { localStorage.removeItem('np_admin_access_token'); } catch {}
          try { localStorage.removeItem('np_admin_token'); } catch {}
          try { localStorage.removeItem('adminToken'); } catch {}
        }
      } catch {}

      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw || '{}');
        const ageOk = !parsed.ts || (Date.now() - parsed.ts < AUTH_MAX_AGE_MS);
        if (!ageOk) {
          try { localStorage.removeItem(STORAGE_KEY); } catch {}
          if (import.meta.env.DEV) console.debug('[Auth] stored session expired');
        } else {
          // Only use stored token if admin_token was not present.
          if (!localStorage.getItem('admin_token') && parsed.token) {
            const normalized = String(parsed.token).replace(/^Bearer\s+/i, '');
            setTokenState(normalized);
            setAuthToken(normalized);
            try { localStorage.setItem('admin_token', normalized); } catch {}
          }
          if (!localStorage.getItem('admin_refresh_token') && parsed.refreshToken) {
            try { localStorage.setItem('admin_refresh_token', String(parsed.refreshToken).replace(/^Bearer\s+/i, '')); } catch {}
          }
          try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ ts: parsed.ts || Date.now() })); } catch {}
          // Only seed a user stub if we have a real session signal (token or cookie-session marker).
          // This prevents ProtectedRoute from rendering protected pages with no auth.
          const hasTokenNow = !!localStorage.getItem('admin_token');
          const canRestore = hasTokenNow || hasLikelyAdminSession();
          if (canRestore && (parsed.email || parsed.role)) {
            setUser(prev => prev || { id: '', email: String(parsed.email || ''), name: '', role: '' });
          }
        }
      }
    } catch {
      if (import.meta.env.DEV) console.warn('[Auth] localStorage hydration failed');
    } finally {
      setIsReady(true);
      if (import.meta.env.DEV) console.debug('[Auth] hydration complete', {
        durationMs: Math.round((typeof performance !== 'undefined' ? performance.now() : 0) - bootstrapStartedAtRef.current),
      });
    }
  }, []);

  // Keep admin_token in sync with in-memory token.
  useEffect(() => {
    if (!isReady) return;
    if (sessionPhase() !== 'open') return;
    try {
      if (token && String(token).trim()) {
        const normalized = String(token).replace(/^Bearer\s+/i, '');
        try { localStorage.setItem('admin_token', normalized); } catch {}
        // Cleanup legacy keys to enforce single-key behavior.
        try { localStorage.removeItem('np_token'); } catch {}
        try { localStorage.removeItem('np_admin_access_token'); } catch {}
        try { localStorage.removeItem('np_admin_token'); } catch {}
        try { localStorage.removeItem('adminToken'); } catch {}
        setAuthToken(normalized);
      } else {
        try { localStorage.removeItem('admin_token'); } catch {}
      }
    } catch {}
  }, [isReady, token]);

  // React to global logout/forbidden events emitted by interceptors
  useEffect(() => {
    function onLogout() {
      // Clear local state + storage; then route to /login (unless already there)
      if (sessionPhase() === 'open') rejectSession();
    }
    function onForbidden() {
      // Only route if currently authenticated; otherwise let ProtectedRoute handle
      if (isAuthenticated) {
        try { navigate('/unauthorized', { replace: true }); } catch {}
      }
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('np:logout', onLogout as any);
      window.addEventListener('np:forbidden', onForbidden as any);
      return () => {
        window.removeEventListener('np:logout', onLogout as any);
        window.removeEventListener('np:forbidden', onForbidden as any);
      };
    }
    return () => {};
  }, [isAuthenticated, navigate, rejectSession]);

  useEffect(() => {
    const otherTab = (event: StorageEvent) => {
      if (event.key !== boundaryKey || event.newValue !== sessionStamp()) return;
      if (sessionPhase() === 'open') { window.location.reload(); return; }
      clearTab();
      setIsLoading(false);
      setIsRestoring(false);
      setIsSessionResolved(true);
      navigate('/login', { replace: true });
    };
    const resume = (event: PageTransitionEvent) => { if (event.persisted) window.location.reload(); };
    window.addEventListener('storage', otherTab);
    window.addEventListener('pageshow', resume);
    return () => { window.removeEventListener('storage', otherTab); window.removeEventListener('pageshow', resume); };
  }, [clearTab, navigate]);

  // Track attempted restore to prevent loops
  const restoreAttemptedRef = useRef(false);

  const restoreSession = useCallback(async (opts?: { force?: boolean; allowOnAuthPage?: boolean }) => {
    const ticket = sessionStamp();
    if (sessionPhase(ticket) !== 'open') { setIsSessionResolved(true); return false; }
    // Skip if already restoring or already attempted with a fully hydrated user profile.
    // NOTE: A token alone is NOT enough for role-gated routes; we must fetch /me to get role.
    const hasFullAuth = !!(user && String(user.role || '').trim());
    const allowOnAuthPage = opts?.allowOnAuthPage === true;
    if (isAuthPage && !allowOnAuthPage) return false;
    // Don't probe /me unless we have some reason to believe a session exists.
    if (!token && !hasLikelyAdminSession() && !allowOnAuthPage) {
      setIsSessionResolved(true);
      return false;
    }
    if (isRestoring) return false;
    if (!opts?.force && (restoreAttemptedRef.current || hasFullAuth)) {
      setIsSessionResolved(true);
      return hasFullAuth && verifiedStamp.current === ticket;
    }
    restoreAttemptedRef.current = true;
    setIsSessionResolved(false);
    setIsRestoring(true);
    const restoreStartedAt = typeof performance !== 'undefined' ? performance.now() : 0;
    let outcome = 'unknown';
    if (import.meta.env.DEV) console.debug('[Auth] session restore start');
    try {
      const res = await adminApi.get(SESSION_ENDPOINT, {
        withCredentials: true,
        timeout: SESSION_RESTORE_TIMEOUT_MS,
        // @ts-expect-error custom flag (suppresses noisy DEV logging)
        skipErrorLog: true,
      });
      if (import.meta.env.DEV) console.debug('[Auth] session restore response', {
        status: res.status,
        durationMs: Math.round((typeof performance !== 'undefined' ? performance.now() : 0) - restoreStartedAt),
      });
      const raw = res.data || {};
      if (sessionStamp() !== ticket) return false;
      const restored = authUserFromResponse(raw);
      if (restored && restored.role && (!hasFullAuth || !user || (restored.id === user.id && restored.role === user.role))) {
        clearAdminEffectiveAccessCache();
        clearAdminFeatureVisibilityCache();
        setIsSessionRejected(false);
        verifiedStamp.current = ticket;
        setUser(restored);
        try {
          const persistPayload = { ts: Date.now() };
          localStorage.setItem(STORAGE_KEY, JSON.stringify(persistPayload));
          if (import.meta.env.DEV) console.debug('[Auth] restore persistence write', {
            tokenPresent: Boolean(token),
            role: restored.role,
          });
        } catch {}
        outcome = 'authenticated';
      } else {
        clearAuthSession();
        outcome = 'invalid-response';
      }
    } catch (e:any) {
      if (sessionStamp() !== ticket) return false;
      const st = e?.response?.status;
      const offline = e?.isOffline === true || e?.code === 'BACKEND_OFFLINE' || e?.code === 'NP_BACKEND_OFFLINE';
      // Treat 404 as non-fatal (no profile) and avoid noisy warning
      if (st === 401) {
        clearAuthSession();
        outcome = 'unauthenticated';
      } else if (offline) {
        clearAuthSession();
        outcome = 'network-failure';
      } else if (import.meta.env.DEV && st !== 404) {
        clearAuthSession();
        outcome = st === 500 ? 'server-error' : 'request-failure';
        console.warn('[Auth] session restore failed', { status: st });
      } else {
        clearAuthSession();
        outcome = 'request-failure';
      }
    } finally {
      if (sessionStamp() === ticket) {
        if (outcome !== 'authenticated') moveSession('signed-out');
        setIsRestoring(false);
        setIsSessionResolved(true);
      }
      if (import.meta.env.DEV) console.debug('[Auth] session resolved', {
        outcome,
        durationMs: Math.round((typeof performance !== 'undefined' ? performance.now() : 0) - restoreStartedAt),
        bootstrapElapsedMs: Math.round((typeof performance !== 'undefined' ? performance.now() : 0) - bootstrapStartedAtRef.current),
      });
    }
    return outcome === 'authenticated' && sessionStamp() === ticket;
  }, [clearAuthSession, token, user, isRestoring, isAuthPage]);

  // Trigger restore after hydration if we are missing profile/role (token alone is not enough for role-gated routes)
  useEffect(() => {
    if (!isReady) return;
    if (isAuthPage) return;
    const missingProfileOrRole = !user || !String(user.role || '').trim();
    if (missingProfileOrRole) {
      restoreSession();
    }
  }, [isReady, user, restoreSession, isAuthPage]);

  const value: AuthContextValue = {
    user: phase === 'open' && verifiedStamp.current === stamp ? user : null,
    token: phase === 'open' ? token : null,
    isAuthenticated,
    isFounder: isAuthenticated && verifiedStamp.current === stamp && isFounder,
    isLoading,
    isReady,
    isRestoring,
    isSessionResolved,
    restoreSession,
    login,
    logout,
    signoutState: phase === 'logout' ? (manualPending.current ? 'pending' : 'uncertain') : phase === 'uncertain' ? 'uncertain' : null,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = (): AuthContextValue => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within an AuthProvider');
  return ctx;
};

export default AuthProvider;
