declare const __NP_REPORTER_VERIFIED_ADMIN_ORIGIN__: string;
declare const __NP_REPORTER_EXPECTED_BUILD__: string;
import { hasReporterProof, reporterContract, runtimeRoot } from '../../../scripts/reporterRoutes.mjs';

// This is eligibility to ask the local host, not proof of live ingress.
export function isReporterContractReady(): boolean {
  return import.meta.env.VITE_COMMUNITY_REPORTER_CONTRACT === 'phase5ab' &&
    typeof __NP_REPORTER_EXPECTED_BUILD__ === 'string' && /^sha256:[a-f0-9]{64}$/.test(__NP_REPORTER_EXPECTED_BUILD__) &&
    typeof __NP_REPORTER_VERIFIED_ADMIN_ORIGIN__ === 'string' && !!__NP_REPORTER_VERIFIED_ADMIN_ORIGIN__ &&
    typeof window !== 'undefined' && window.location.origin === __NP_REPORTER_VERIFIED_ADMIN_ORIGIN__;
}

export function expectedReporterBuild(): string {
  requireReporterContract();
  return __NP_REPORTER_EXPECTED_BUILD__;
}

export async function verifyReporterHost(signal: AbortSignal): Promise<boolean> {
  const pin = expectedReporterBuild();
  const response = await fetch(`${runtimeRoot}/contract`, { method: 'GET', credentials: 'omit', cache: 'no-store',
    redirect: 'error', headers: { Accept: 'application/json' }, signal });
  if (response.status !== 200 || response.redirected || response.headers.get('X-NP-Reporter-Build') !== pin ||
      response.headers.get('X-NP-Reporter-Contract') !== reporterContract || ![null, '0'].includes(response.headers.get('Age')) ||
      !['Cache-Control', 'CDN-Cache-Control', 'Surrogate-Control'].every(key =>
        response.headers.get(key)?.split(',').some(t => t.trim().toLowerCase() === 'no-store'))) return false;
  return hasReporterProof(await response.json(), pin);
}

export const reporterContractUnavailable = 'Reporter operations are unavailable until the corrected Backend is verified.';

export function requireReporterContract(): void {
  if (!isReporterContractReady()) throw new Error(reporterContractUnavailable);
}

export function reporterIsFounder(role: unknown): boolean {
  return typeof role === 'string' && role.trim().toLowerCase() === 'founder';
}

export function reporterCanManage(role: unknown): boolean {
  return reporterIsFounder(role) || (typeof role === 'string' && role.trim().toLowerCase() === 'admin');
}

export function reporterActionError(error: unknown): string {
  const failure = error as { response?: { status?: number; data?: { code?: string } }; status?: number } | null;
  const status = failure?.response?.status ?? failure?.status;
  const code = failure?.response?.data?.code;
  if (code === 'REPORTER_RUNTIME_UNAVAILABLE' || code === 'REPORTER_OPERATION_UNKNOWN') return reporterContractUnavailable;
  if (code === 'REPORTER_RESULT_UNCONFIRMED') return 'The operation may have been applied. Refresh the authorized record before taking further action.';
  if (status === 401) return 'Session expired. Sign in again.';
  if (status === 403) return 'Permission denied. This action was not authorized.';
  if (status === 404) return 'Record or operation unavailable. Refresh the authorized view.';
  if (status === 409) {
    if (code === 'VERIFIED_EMAIL_CHANGE_REQUIRED') return 'An established or ambiguous account cannot be edited here. Use the verified reporter email-change flow.';
    if (code === 'EMAIL_ALREADY_IN_USE') return 'That address is already in use. No accounts will be merged.';
    return 'Conflict: stop and review the current record. Do not retry through another route.';
  }
  if (status === 400 || status === 422) return 'The Backend rejected this request. Check the selected record and input.';
  if (error instanceof Error && error.message === reporterContractUnavailable) return reporterContractUnavailable;
  return 'The result could not be confirmed. Refresh the record before taking further action.';
}
