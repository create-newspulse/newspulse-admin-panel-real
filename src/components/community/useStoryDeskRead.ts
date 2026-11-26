import { useEffect, useState } from 'react';
import { reporterActionError } from '@/lib/communityReporter/phase5Contract';

type Read<T> = (signal: AbortSignal) => Promise<T>;

// Do not display or retain a previous identity/filter's rows as the result of the next read.
export function useStoryDeskRead<T>(read: Read<T> | null) {
  const [version, setVersion] = useState(0);
  const [settled, setSettled] = useState<{
    read: Read<T>; version: number; data?: T; error?: string; denied?: boolean;
  } | null>(null);
  useEffect(() => {
    setSettled(null);
    if (!read) return;
    const controller = new AbortController();
    read(controller.signal).then(
      data => { if (!controller.signal.aborted) setSettled({ read, version, data }); },
      error => {
        const status = error?.response?.status ?? error?.status;
        if (!controller.signal.aborted) setSettled({ read, version, error: reporterActionError(error), denied: status === 401 || status === 403 });
      },
    );
    return () => controller.abort();
  }, [read, version]);
  const current = settled?.read === read && settled.version === version ? settled : null;
  return { data: current?.data, error: current?.error, denied: current?.denied === true,
    loading: !!read && !current, refresh: () => setVersion(v => v + 1) };
}
