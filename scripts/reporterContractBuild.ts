import { consistentReporterTargets } from './reporterRoutes.mjs';
type Environment = Readonly<Record<string, string | undefined>>;
type Rewrite = { source: string; destination: string; has?: unknown; missing?: unknown };
type Routing = { rewrites: readonly Rewrite[]; routes?: unknown; redirects?: unknown };

const loopback = (url: URL) => ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);

function origin(value?: string) {
  if (!value || !URL.canParse(value)) return null;
  const url = new URL(value);
  return value === url.origin && (url.protocol === 'https:' || (url.protocol === 'http:' && loopback(url))) ? url : null;
}

// This permits an anonymous readiness check. Only the host's live dispatch can admit operations.
export function verifiedReporterAdminOrigin(env: Environment, command: string, mode: string,
  devProxy: string, _routing: Routing, preview = false): string {
  if (env.VITE_COMMUNITY_REPORTER_CONTRACT !== 'phase5ab' || preview || env.VERCEL || env.VERCEL_ENV || env.RENDER ||
      [env.NEWS_PULSE_DEPLOYMENT, env.NEWS_PULSE_ENV].some(v => /^(prod|production)$/i.test(v || '')) ||
      !/^sha256:[a-f0-9]{64}$/.test(env.REPORTER_RUNTIME_EXPECTED_BUILD || '')) return '';
  const backend = origin(env.VITE_REPORTER_PHASE5E1_VERIFIED_ORIGIN);
  const admin = origin(env.VITE_REPORTER_PHASE5E1_ADMIN_ORIGIN);
  if (!backend || !admin || backend.origin === admin.origin) return '';
  if (!loopback(admin) || !loopback(backend) || !(command === 'serve' && mode === 'development' || command === 'build' && mode === 'production')) return '';
  const target = origin(devProxy);
  if (backend.origin !== target?.origin) return '';

  // These browser clients only use /admin-api. A stale direct-base or a conflicting
  // proxy hint is not a second way to certify the actual destination.
  return consistentReporterTargets(env, target.origin) ? admin.origin : '';
}
