import { afterEach, beforeEach, vi } from 'vitest';
import { verifiedReporterAdminOrigin } from '../../scripts/reporterContractBuild';

// Only explicitly opted-in suites model a verified loopback deployment. No HTTP server is started.
export function useVerifiedReporterFixture() {
  beforeEach(() => {
    const backend = 'http://127.0.0.1:5082';
    const build = 'sha256:' + 'a'.repeat(64);
    const pin = verifiedReporterAdminOrigin({
      VITE_COMMUNITY_REPORTER_CONTRACT: 'phase5ab', VITE_REPORTER_PHASE5E1_VERIFIED_ORIGIN: backend,
      REPORTER_RUNTIME_EXPECTED_BUILD: build,
      VITE_REPORTER_PHASE5E1_ADMIN_ORIGIN: window.location.origin,
    }, 'serve', 'development', backend, { rewrites: [] });
    vi.stubGlobal('__NP_REPORTER_VERIFIED_ADMIN_ORIGIN__', pin);
    vi.stubGlobal('__NP_REPORTER_EXPECTED_BUILD__', build);
  });
  afterEach(() => vi.unstubAllGlobals());
}
