import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useAuth } from '@/context/AuthContext';
import { isReporterContractReady, reporterActionError, reporterCanManage, reporterContractUnavailable } from '@/lib/communityReporter/phase5Contract';
import { record } from '@/lib/communityReporter/directoryContract';

export type DirectoryScope = { role: string; actor: string };
export const privateQuery = { retry: false, gcTime: 0, refetchOnWindowFocus: false } as const;
export const directoryKey = (scope: DirectoryScope) => ['private-reporter-directory', scope.actor, scope.role] as const;
export const button = 'rounded border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-800 disabled:opacity-50';
export const field = 'block w-full rounded border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-900';

// Both routes (and any queue caller) must already be inside the effective Q gate.
// Mount private queries/forms only after authentication, role and contract resolve.
export function DirectoryGate({ children }: { children: (scope: DirectoryScope) => ReactNode }) {
  const auth = useAuth();
  if (!auth.isReady || !auth.isSessionResolved || auth.isRestoring || auth.isLoading) return <p role="status">Checking directory access…</p>;
  if (!auth.isAuthenticated || !auth.user?.id || !reporterCanManage(auth.user.role)) {
    return <p role="alert">The reporter directory requires an authorized Founder or Admin.</p>;
  }
  if (!isReporterContractReady()) return <p role="alert">{reporterContractUnavailable}</p>;
  const scope = { actor: auth.user.id, role: String(auth.user.role) };
  return <div key={`${scope.actor}:${scope.role}`}>{children(scope)}</div>;
}

export function DirectoryPanel({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [close]);
  return <div className="fixed inset-0 z-40 flex justify-end bg-slate-950/35">
    <aside role="dialog" aria-modal="true" aria-label={title} className="h-full w-full max-w-2xl space-y-4 overflow-y-auto bg-white p-5 shadow-xl">
      <header className="flex items-center justify-between gap-4">
        <h2 className="text-xl font-semibold">{title}</h2>
        <button type="button" className={button} onClick={close}>Close</button>
      </header>
      {children}
    </aside>
  </div>;
}

export interface DirectoryOutcome { message: string; review?: boolean }
type Notice = 'idle' | 'working' | 'confirmed' | 'review' | 'denied';

export function useDirectoryOperation() {
  const [notice, setNotice] = useState<{ kind: Notice; message: string }>({ kind: 'idle', message: '' });
  // The synchronous lock prevents two clicks before React has rendered disabled controls.
  const locked = useRef(false);
  async function run(task: () => Promise<DirectoryOutcome>) {
    if (locked.current) return;
    locked.current = true;
    setNotice({ kind: 'working', message: 'Waiting for the server…' });
    try {
      const result = await task();
      locked.current = result.review === true;
      setNotice({ kind: result.review ? 'review' : 'confirmed', message: result.message });
    } catch (error) {
      const response = record(record(error).response);
      const status = response.status ?? record(error).status;
      const code = record(response.data).code;
      const message = status === 409 && code === 'CONTACT_CHANGED'
        ? 'The contact changed. Stop and refresh the profile before reviewing a new correction.'
        : reporterActionError(error);
      setNotice({ kind: status === 401 || status === 403 ? 'denied' : 'review', message });
      // No automatic mutation retry, route fallback or release of the lock on uncertain results.
    }
  }
  function reviewed() {
    if (notice.kind !== 'working' && notice.kind !== 'denied') {
      locked.current = false;
      setNotice({ kind: 'idle', message: '' });
    }
  }
  return {
    run, reviewed, message: notice.message, denied: notice.kind === 'denied',
    needsReview: notice.kind === 'review', pending: notice.kind === 'working', disabled: locked.current,
  };
}

export function Pagination({ page, limit, total, change, disabled = false }: {
  page: number; limit: number; total: number; change: (page: number) => void; disabled?: boolean;
}) {
  return <nav aria-label="Results pages" className="flex items-center gap-3 text-sm">
    <button type="button" className={button} disabled={page <= 1 || disabled} onClick={() => change(page - 1)}>Previous</button>
    <span>Page {page} · {total} matching</span>
    <button type="button" className={button} disabled={page * limit >= total || disabled} onClick={() => change(page + 1)}>Next</button>
  </nav>;
}
