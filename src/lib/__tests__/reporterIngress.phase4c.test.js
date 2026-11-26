import { Readable } from 'node:stream';
import { afterEach, expect, it, vi } from 'vitest';
import { reporterMiddleware } from '../../../scripts/reporterIngress.mjs';
import { reporterCapabilities, reporterContract, runtimeRoot } from '../../../scripts/reporterRoutes.mjs';
import { verifiedReporterAdminOrigin } from '../../../scripts/reporterContractBuild';
import { reporterAdminRequest, rejectOtherReporterTransport } from '../communityReporter/reporterTransport';
import { useVerifiedReporterFixture } from '@/tests/verifiedReporterBackend';
import { AxiosHeaders } from 'axios';

useVerifiedReporterFixture();
const admin = 'http://127.0.0.1:8201', backend = 'http://127.0.0.1:8202', build = 'sha256:' + 'a'.repeat(64);
const key = Symbol.for('newspulse.reporter.local-ingress.v1');
const hdr = { 'X-NP-Reporter-Build': build, 'X-NP-Reporter-Contract': reporterContract, 'Cache-Control': 'private, no-store',
  'CDN-Cache-Control': 'no-store', 'Surrogate-Control': 'no-store' };
const proof = () => Response.json({ ok: true, buildId: build, contract: reporterContract, capabilities: reporterCapabilities }, { headers: hdr });
const desk = runtimeRoot + '/admin/community/my-stories', preview = runtimeRoot + '/admin/community-reporter/contacts/rebuild';
function setup() {
  const env = { VITE_COMMUNITY_REPORTER_CONTRACT: 'phase5ab', REPORTER_RUNTIME_EXPECTED_BUILD: build,
    VITE_REPORTER_PHASE5E1_VERIFIED_ORIGIN: backend, VITE_REPORTER_PHASE5E1_ADMIN_ORIGIN: admin };
  for (const [k,v] of Object.entries(env)) vi.stubEnv(k, v);
  const dispatch = vi.fn(async url => url === runtimeRoot + '/contract' ? proof() : Response.json({ ok: true }, { headers: hdr }));
  process[key] = { origin: backend, buildId: build, expiresAt: Date.now() + 60_000, dispatch };
  return { dispatch, env };
}
async function send(url, method = 'GET', data) {
  const req = Object.assign(Readable.from(data === undefined ? [] : [Buffer.from(JSON.stringify(data))]), {
    method, url, headers: { host: new URL(admin).host, origin: admin, 'content-type': 'application/json',
      'x-np-reporter-build': build, authorization: 'Bearer synthetic', cookie: 'other=unused; np_admin=synthetic' } });
  const res = { setHeader: vi.fn(), writeHead: vi.fn(), end: vi.fn() }, next = vi.fn();
  await reporterMiddleware(admin, backend)(req, res, next);
  return { status: res.writeHead.mock.calls[0]?.[0], data: res.end.mock.calls[0] && JSON.parse(res.end.mock.calls[0][0]), next };
}
afterEach(() => { delete process[key]; vi.unstubAllEnvs(); });
it('separates anonymous proof from a pinned credential-bearing operation and preserves the query', async () => {
  const { dispatch } = setup(), url = desk + '?page=2&limit=5';
  expect((await send(url)).status).toBe(200);
  expect(dispatch.mock.calls.map(c => c[0])).toEqual([runtimeRoot + '/contract', url]);
  expect(dispatch.mock.calls[0][1]).toMatchObject({ headers: { Accept: 'application/json' }, credentials: 'omit', redirect: 'error' });
  expect(Object.keys(dispatch.mock.calls[0][1].headers)).toEqual(['Accept']);
  expect(dispatch.mock.calls[1][1].headers).toMatchObject({ 'X-NP-Reporter-Build': build, Cookie: 'np_admin=synthetic' });
});
it.each(['missing', 'expired', 'conflict', 'stale'])('makes no dispatch with %s binding evidence', async mode => {
  const { dispatch } = setup();
  if (mode === 'missing') delete process[key];
  if (mode === 'expired') process[key].expiresAt = Date.now() - 1;
  if (mode === 'conflict') vi.stubEnv('VITE_API_BASE_URL', admin);
  if (mode === 'stale') process[key].buildId = 'sha256:' + 'b'.repeat(64);
  expect((await send(desk)).status).toBe(503); expect(dispatch).not.toHaveBeenCalled();
});
it('refuses an operation when verification expires after the anonymous proof', async () => {
  const { dispatch } = setup(); dispatch.mockImplementationOnce(() => { delete process[key]; return proof(); });
  expect((await send(desk)).status).toBe(503); expect(dispatch).toHaveBeenCalledTimes(1);
});
it('never uses the legacy settings path or a different settings store; a normal CMS path falls through', async () => {
  const { dispatch } = setup();
  for (const path of ['/admin-api/admin/community/settings/community-reporter','/settings/community-reporter',
    '/admin-api/admin/founder/feature-toggles', runtimeRoot + '/admin/settings/community-reporter']) {
    const r = await send(path); expect([404,503]).toContain(r.status); expect(r.next).not.toHaveBeenCalled();
  }
  expect(dispatch).not.toHaveBeenCalled(); expect((await send('/admin-api/articles/slug/example')).next).toHaveBeenCalledOnce();
});
it('allows only exact rebuild previews and reports a damaged write receipt as unconfirmed', async () => {
  const { dispatch } = setup();
  expect((await send(preview, 'POST', { dryRun: false })).status).toBe(503);
  expect(dispatch).toHaveBeenCalledTimes(1);
  dispatch.mockImplementationOnce(proof).mockResolvedValueOnce(Response.json({ ok: true }));
  const r = await send(preview, 'POST', { dryRun: true });
  expect(r.status).toBe(502); expect(r.data.code).toBe('REPORTER_RESULT_UNCONFIRMED'); expect(dispatch).toHaveBeenCalledTimes(3);
});
it('browser clients choose the local versioned route or refuse; ordinary CMS stays independent', () => {
  vi.stubEnv('VITE_COMMUNITY_REPORTER_CONTRACT', 'phase5ab');
  const cfg = { url: '/community/my-stories', method: 'GET', headers: new AxiosHeaders(), params: { page: 2 } };
  expect(reporterAdminRequest(cfg, () => null)).toBe(true);
  expect(cfg).toMatchObject({ url: desk, baseURL: window.location.origin, params: { page: 2 } });
  expect(cfg.headers.get('X-NP-Reporter-Build')).toBe(build);
  for (const p of ['/community/settings/community-reporter', '/founder/feature-toggles', backend + '/api/admin/community/stats']) {
    expect(() => reporterAdminRequest({ ...cfg, url: p }, () => null)).toThrow(/unavailable/i);
    expect(() => rejectOtherReporterTransport(p)).toThrow(/unavailable/i);
  }
  expect(reporterAdminRequest({ ...cfg, url: '/articles/slug/community-reporter' }, () => null)).toBe(false);
});
it('permits local build eligibility only with consistent targets, not as dispatch authorization', () => {
  const { env } = setup();
  expect(verifiedReporterAdminOrigin(env,'build','production',backend,{ rewrites: [] })).toBe(admin);
  expect(verifiedReporterAdminOrigin({ ...env, VERCEL: '1' },'build','production',backend,{ rewrites: [] })).toBe('');
});
