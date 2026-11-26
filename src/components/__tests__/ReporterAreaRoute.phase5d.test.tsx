import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import ReporterAreaRoute from '@/components/community/ReporterAreaRoute';
import { useVerifiedReporterFixture } from '@/tests/verifiedReporterBackend';
import { verifiedReporterAdminOrigin } from '../../../scripts/reporterContractBuild';
import { reporterCapabilities } from '../../../scripts/reporterRoutes.mjs';

useVerifiedReporterFixture();

const fixture = vi.hoisted(() => ({
  role: 'editor', queue: true, portal: false, mount: vi.fn(), error: null as Error | null,
}));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({
  user: { id: 'synthetic-staff', role: fixture.role }, isReady: true, isAuthenticated: true,
}) }));
vi.mock('@/hooks/useAdminEffectiveAccess', () => ({ useAdminEffectiveAccess: () => ({
  error: fixture.error, isLoading: false,
  backendAccess: {
    community_reporter_queue: { allowed: fixture.queue, visible: true, reason: 'Queue grant denied.' },
    reporter_portal_admin: { allowed: fixture.portal, visible: true, reason: 'Portal grant denied.' },
  },
}) }));

function PrivateDesk() { fixture.mount(); return <p>Private desk mounted</p>; }
afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.clearAllMocks(); fixture.error = null; });

it.each([
  ['founder', true, true, 'management', true],
  ['admin', true, false, 'management', true],
  ['admin', false, true, 'management', false],
  ['editor', true, false, 'queue', true],
  ['editor', false, false, 'queue', false],
  ['editor', true, true, 'management', false],
  ['admin', true, true, 'portal', true],
  ['admin', false, true, 'portal', false],
  ['admin', true, false, 'portal', false],
  ['editor', true, true, 'portal', false],
] as const)('%s / Q=%s P=%s %s: expected mount=%s', async (role, queue, portal, kind, allowed) => {
  Object.assign(fixture, { role, queue, portal }); vi.stubEnv('VITE_COMMUNITY_REPORTER_CONTRACT', 'phase5ab');
  const build = 'sha256:' + 'a'.repeat(64);
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true, buildId: build, contract: 'np.community-reporter.v1', capabilities: reporterCapabilities },
    { headers: { 'X-NP-Reporter-Build': build, 'X-NP-Reporter-Contract': 'np.community-reporter.v1', 'Cache-Control': 'no-store',
      'CDN-Cache-Control': 'no-store', 'Surrogate-Control': 'no-store' } })));
  render(<MemoryRouter initialEntries={['/community/test']}><Routes><Route path="/community/test" element={
    <ReporterAreaRoute management={kind === 'management'} portal={kind === 'portal'}><PrivateDesk /></ReporterAreaRoute>
  }/><Route path="/unauthorized" element={<p>No access</p>}/></Routes></MemoryRouter>);
  if (allowed) await waitFor(() => expect(fixture.mount).toHaveBeenCalled());
  else expect(fetch).not.toHaveBeenCalled();
  expect(fixture.mount.mock.calls.length > 0).toBe(allowed);
});
it.each(['unknown backend', 'unconfirmed access'])('never mounts private queries with %s', condition => {
  Object.assign(fixture, { role: 'admin', queue: true, portal: true });
  vi.stubEnv('VITE_COMMUNITY_REPORTER_CONTRACT', condition === 'unknown backend' ? '' : 'phase5ab');
  if (condition === 'unconfirmed access') fixture.error = new Error('access unavailable');
  render(<MemoryRouter><ReporterAreaRoute><PrivateDesk /></ReporterAreaRoute></MemoryRouter>);
  expect(screen.queryByText('Private desk mounted')).not.toBeInTheDocument();
  expect(fixture.mount).not.toHaveBeenCalled();
});

it.each(['founder', 'admin'])('does not treat a successful %s session or the old deployment flag as draft privacy evidence', role => {
  Object.assign(fixture, { role, queue: true, portal: true });
  vi.stubEnv('VITE_COMMUNITY_REPORTER_CONTRACT', 'phase5ab');
  const backend = 'http://127.0.0.1:5082';
  const local = { VITE_COMMUNITY_REPORTER_CONTRACT: 'phase5ab', VITE_REPORTER_PHASE5E1_ADMIN_ORIGIN: window.location.origin,
    REPORTER_RUNTIME_EXPECTED_BUILD: 'sha256:' + 'a'.repeat(64) };
  const verified = { ...local, VITE_REPORTER_PHASE5E1_VERIFIED_ORIGIN: backend };
  for (const [env, target] of [
    [local, backend], // Old-only, mixed or unverified fleet: operator must withhold the final pin.
    [verified, 'http://127.0.0.1:5083'], // Configuration drift.
    [{ ...verified, VITE_ADMIN_API_BASE: 'https://ignored.invalid' }, backend],
    [{ ...verified, VITE_REPORTER_PHASE5E1_VERIFIED_ORIGIN: `${backend}/api` }, backend],
    [{ ...verified, VITE_REPORTER_PHASE5E1_ADMIN_ORIGIN: 'http://localhost:5999' }, backend], // Valid build, wrong browser.
  ] as const) {
    vi.stubGlobal('__NP_REPORTER_VERIFIED_ADMIN_ORIGIN__', verifiedReporterAdminOrigin(env, 'serve', 'development', target, { rewrites: [] }));
    render(<MemoryRouter><ReporterAreaRoute portal><PrivateDesk /></ReporterAreaRoute></MemoryRouter>);
    expect(screen.getByRole('status')).toHaveTextContent(/unavailable/i);
    expect(fixture.mount).not.toHaveBeenCalled(); cleanup();
  }
});

it('refuses every hosted build without a verified ingress, including apparently consistent rewrites and build pins', () => {
  const backend = 'https://backend.fixture.invalid', admin = 'https://admin.fixture.invalid';
  const env = { VITE_COMMUNITY_REPORTER_CONTRACT: 'phase5ab', VITE_REPORTER_PHASE5E1_VERIFIED_ORIGIN: backend,
    VITE_REPORTER_PHASE5E1_ADMIN_ORIGIN: admin, VERCEL: '1', REPORTER_RUNTIME_EXPECTED_BUILD: 'sha256:' + 'a'.repeat(64) };
  const rule = { source: '/admin-api/:path*', destination: `${backend}/api/:path*` };
  const check = (environment: Record<string, string>, rewrites = [rule], preview = false) =>
    verifiedReporterAdminOrigin(environment, 'build', 'production', '', { rewrites }, preview);
  expect(check(env)).toBe('');
  expect(check({ ...env, ADMIN_BACKEND_URL: backend }, [{ ...rule, destination: 'https://old.invalid/api/:path*' }])).toBe('');
  expect(check(env, [{ source: '/admin-api/admin/community/:path*', destination: 'https://mixed.invalid/api/:path*' }, rule])).toBe('');
  expect(check(env, [{ ...rule, destination: '/api/admin-proxy/:path*' }])).toBe('');
  expect(check({ ...env, VERCEL: '' })).toBe('');
  expect(check(env, [rule], true)).toBe('');
  expect(check({ ...env, VITE_REPORTER_PHASE5E1_ADMIN_ORIGIN: backend })).toBe('');
});
