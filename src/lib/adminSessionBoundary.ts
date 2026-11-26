// This stamp can invalidate work. It is never evidence of identity or authority.
export const boundaryKey = 'np:admin:account-transition';
type Phase = 'open' | 'login' | 'logout' | 'uncertain' | 'signed-out';
const initial = 'initial:open';
const unavailable = 'storage:uncertain';
const listeners = new Set<() => void>();
let storageFailed = false;

export function sessionStamp(): string {
  try {
    if (storageFailed || sessionStorage.getItem(boundaryKey) === 'denied') return unavailable;
    const value = localStorage.getItem(boundaryKey);
    return value === null ? initial : /^[\da-f-]+:(open|login|logout|uncertain|signed-out)$/i.test(value) ? value : unavailable;
  } catch { return unavailable; }
}

export function sessionPhase(stamp = sessionStamp()): Phase {
  return stamp.slice(stamp.indexOf(':') + 1) as Phase;
}

export function subscribeSession(listener: () => void) {
  listeners.add(listener);
  const storage = (e: StorageEvent) => { if (!e.key || e.key === boundaryKey) listener(); };
  window.addEventListener('storage', storage);
  return () => { listeners.delete(listener); window.removeEventListener('storage', storage); };
}

export function moveSession(phase: Phase): string {
  const stamp = `${crypto.randomUUID()}:${phase}`;
  try {
    localStorage.setItem(boundaryKey, stamp);
    sessionStorage.removeItem(boundaryKey);
    storageFailed = false;
  } catch {
    storageFailed = true;
    try { sessionStorage.setItem(boundaryKey, 'denied'); } catch { /* inaccessible storage is restrictive */ }
  }
  for (const notify of listeners) notify();
  return sessionStamp();
}

export function checkSession(stamp: string) {
  if (sessionStamp() !== stamp) throw new DOMException('Account changed; request discarded', 'AbortError');
}

// The lock also covers Set-Cookie delivery, including across tabs. Do not
// start a competing login/logout/refresh on browsers unable to serialize them.
export function credentialWrite<T>(stamp: string, action: () => Promise<T>): Promise<T> {
  if (!navigator.locks) return Promise.reject(new Error('Secure account transition is unavailable in this browser.'));
  return navigator.locks.request('np:admin:credential-write', () => { checkSession(stamp); return action(); });
}

export async function serializeLogout(stamp: string, revoke: (useOriginalBearer: boolean) => Promise<void>) {
  if (!navigator.locks) throw new Error('Secure logout is unavailable in this browser.');
  const finished = await navigator.locks.request('np:admin:credential-write', { ifAvailable: true }, async lock => {
    if (!lock) return false;
    checkSession(stamp);
    await revoke(true);
    return true;
  });
  // A preceding refresh can rotate the token. Use its settled cookie, not the old bearer.
  if (!finished) await credentialWrite(stamp, () => revoke(false));
}

export type StampedRequest = { npSessionStamp?: string };
export function stampRequest(config: object) {
  const tagged = config as StampedRequest;
  tagged.npSessionStamp ??= sessionStamp();
  checkSession(tagged.npSessionStamp);
}

export function checkResponse(config?: object) {
  const stamp = (config as StampedRequest | undefined)?.npSessionStamp;
  if (stamp !== undefined) checkSession(stamp);
}
