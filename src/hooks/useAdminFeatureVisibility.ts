import { useCallback, useEffect, useMemo, useState } from 'react';
import { getAdminFeatureVisibility, putAdminFeatureVisibility } from '@/api/ownerZone';
import { checkSession, sessionStamp } from '@/lib/adminSessionBoundary';
import {
  DEFAULT_ADMIN_FEATURE_VISIBILITY,
  normalizeAdminFeatureVisibility,
  OWNER_VISIBILITY_EVENT,
  type AdminFeatureVisibilityState,
} from '@/lib/adminFeatureVisibility';

let cachedVisibility: AdminFeatureVisibilityState = { ...DEFAULT_ADMIN_FEATURE_VISIBILITY };
let hasFetchedVisibility = false;
let generation = 0;
let inflightVisibilityRequest: Promise<AdminFeatureVisibilityState> | null = null;

function emitVisibility(state: AdminFeatureVisibilityState) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(OWNER_VISIBILITY_EVENT, { detail: state }));
}

function updateCache(state: AdminFeatureVisibilityState) {
  cachedVisibility = { ...state };
  hasFetchedVisibility = true;
  emitVisibility(cachedVisibility);
  return cachedVisibility;
}

export function clearAdminFeatureVisibilityCache() {
  generation++;
  cachedVisibility = { ...DEFAULT_ADMIN_FEATURE_VISIBILITY };
  hasFetchedVisibility = false;
  inflightVisibilityRequest = null;
  emitVisibility(cachedVisibility);
}

async function loadVisibility(): Promise<AdminFeatureVisibilityState> {
  if (hasFetchedVisibility) return cachedVisibility;
  if (!inflightVisibilityRequest) {
    const version = generation, stamp = sessionStamp();
    inflightVisibilityRequest = getAdminFeatureVisibility()
      .then((state) => {
        checkSession(stamp);
        if (version !== generation) throw new DOMException('Visibility changed', 'AbortError');
        return updateCache(state);
      })
      .finally(() => {
        if (version === generation) inflightVisibilityRequest = null;
      });
  }
  return inflightVisibilityRequest;
}

export function useAdminFeatureVisibility(options?: { enabled?: boolean }) {
  const enabled = options?.enabled ?? true;
  const [visibility, setVisibility] = useState<AdminFeatureVisibilityState>(cachedVisibility);
  const [isLoading, setIsLoading] = useState<boolean>(enabled && !hasFetchedVisibility);
  const [error, setError] = useState<Error | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const refresh = useCallback(async () => {
    if (!enabled) return cachedVisibility;
    const stamp = sessionStamp(), version = generation;
    setIsLoading(true);
    try {
      const next = await loadVisibility();
      if (stamp !== sessionStamp() || version !== generation) return cachedVisibility;
      setVisibility(next);
      setError(null);
      return next;
    } catch (err) {
      if (stamp !== sessionStamp() || version !== generation) return cachedVisibility;
      setError(err instanceof Error ? err : new Error('Failed to load feature visibility'));
      setVisibility(cachedVisibility);
      throw err;
    } finally {
      if (stamp === sessionStamp() && version === generation) setIsLoading(false);
    }
  }, [enabled]);

  const save = useCallback(async (nextState: AdminFeatureVisibilityState) => {
    const stamp = sessionStamp(), version = generation;
    const current = () => { checkSession(stamp); if (version !== generation) throw new DOMException('Visibility changed', 'AbortError'); };
    setIsSaving(true);
    try {
      await putAdminFeatureVisibility(nextState);
      current();
      hasFetchedVisibility = false;
      const refreshed = await getAdminFeatureVisibility();
      current();
      const normalized = updateCache(normalizeAdminFeatureVisibility(refreshed));
      setVisibility(normalized);
      setError(null);
      return normalized;
    } catch (err) {
      current();
      setError(err instanceof Error ? err : new Error('Failed to save feature visibility'));
      throw err;
    } finally {
      setIsSaving(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void refresh().catch(() => undefined);
  }, [enabled, refresh]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onVisibility = (event: Event) => {
      const detail = (event as CustomEvent<AdminFeatureVisibilityState>).detail;
      if (!detail) return;
      setVisibility(normalizeAdminFeatureVisibility(detail));
      setIsLoading(false);
    };
    window.addEventListener(OWNER_VISIBILITY_EVENT, onVisibility as EventListener);
    return () => window.removeEventListener(OWNER_VISIBILITY_EVENT, onVisibility as EventListener);
  }, []);

  return useMemo(
    () => ({ visibility, isLoading, isSaving, error, refresh, save }),
    [visibility, isLoading, isSaving, error, refresh, save],
  );
}