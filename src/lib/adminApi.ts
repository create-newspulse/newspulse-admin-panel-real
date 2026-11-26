import { api, apiUrl, adminApi, adminUrl, getAuthToken } from './api';
import { safeErrorMessage } from './error';
import { reporterIsFounder } from './communityReporter/phase5Contract';

function stripTrailingSlashes(s: string) {
  return (s || '').replace(/\/+$/, '');
}

// Preserve existing exports used across the app.
export const adminRoot = stripTrailingSlashes(adminUrl('/'));
export const ADMIN_API_BASE = adminRoot;
export { adminApi, getAuthToken };

// Resolve an API path relative to the chosen base.
// Accepts legacy forms like '/api/admin/...' and normalizes to '/admin/...'.
export function resolveAdminPath(p: string): string {
  const s0 = (p || '').toString().trim();
  if (!s0) return adminUrl('/');
  if (/^https?:\/\//i.test(s0)) return s0;

  let clean = s0.startsWith('/') ? s0 : `/${s0}`;

  // Normalize legacy '/api/admin/*' -> '/admin/*'
  if (clean === '/api/admin') clean = '/admin';
  if (clean.startsWith('/api/admin/')) clean = clean.replace(/^\/api\/admin\//, '/admin/');
  if (clean.startsWith('/admin/')) return adminUrl(clean);
  // If a caller accidentally provides '/api/*', keep it on the public API base.
  if (clean.startsWith('/api/')) return apiUrl(clean);
  return adminUrl(clean);
}

// OTP Password Reset helpers (backend exposes /api/auth/otp/*)
function otpEndpoint(segment: string) {
  return `/auth/otp/${segment}`;
}

// Structured OTP request: always returns an object with success flag
export interface OtpRequestResult {
  success: boolean;
  message: string;
  status?: number;
  data?: any;
}
export async function requestPasswordResetOtp(email: string): Promise<OtpRequestResult> {
  const path = otpEndpoint('request');
  try {
    const res = await api.post(path, { email });
    const data = res.data || {};
    const success = data.success === true || data.ok === true;
    const message = success ? 'OTP sent to your email.' : safeErrorMessage({ body: data, status: res.status }, 'Failed to send OTP email');
    return { success, message, status: res.status, data };
  } catch (err: any) {
    const status = err?.response?.status;
    const data = err?.response?.data || {};
    const message = safeErrorMessage(err, 'Failed to send OTP email');
    console.error('[OTP][api][request][error]', { status });
    return { success: false, message, status, data };
  }
}

export async function verifyPasswordOtp(email: string, otp: string) {
  const path = otpEndpoint('verify');
  return (await api.post(path, { email, otp })).data;
}

export async function resetPasswordWithOtp(email: string, otp: string, password: string) {
  const path = otpEndpoint('reset');
  return (await api.post(path, { email, code: otp, newPassword: password })).data;
}

export async function resetPasswordWithToken(email: string, resetToken: string, password: string) {
  const path = otpEndpoint('reset');
  return (await api.post(path, { email, resetToken, newPassword: password })).data;
}

// Unified admin login with automatic path fallback
export interface LoginDTO { email: string; password: string }
export async function loginAdmin(dto: LoginDTO) {
  const paths = [resolveAdminPath('/login')];
  let lastErr: any = null;
  for (const p of paths) {
    try {
      const res = await adminApi.post(p, dto);
      const data = res.data || {};
      const user = data.user || data.data?.user || {
        id: data.id || data._id,
        email: data.email,
        name: data.name,
        role: data.role,
      };
      const token = data.token || data.accessToken || null;
      return { ok: true, token, user };
    } catch (e: any) {
      lastErr = e;
      const status = e?.response?.status;
      // Fallback only on 404/405; abort early on auth errors
      if (status === 401 || status === 403) break;
      continue;
    }
  }
  throw lastErr || new Error('Login failed');
}

export async function getSystemHealth(): Promise<any> {
  const { data } = await adminApi.get('/system/health');
  return data;
}

// --- Founder Feature Toggles (Community Reporter) ---
// ON = closed, OFF = open
export type FounderFeatureToggles = {
  communityReporterClosed: boolean;
  reporterPortalClosed: boolean;
  youthPulseSubmissionsClosed: boolean;
  updatedAt?: string;
};

type FounderFeatureTogglePayload = Record<string, unknown>;

function readOptionalBoolean(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true') return true;
    if (normalized === 'false') return false;
  }
  if (typeof value === 'number') {
    if (value === 1) return true;
    if (value === 0) return false;
  }
  return undefined;
}

function pickOptionalBoolean(source: FounderFeatureTogglePayload, keys: string[]): boolean | undefined {
  for (const key of keys) {
    const next = readOptionalBoolean(source[key]);
    if (typeof next === 'boolean') return next;
  }
  return undefined;
}

function normalizeFounderFeatureToggles(raw: unknown): FounderFeatureToggles {
  const payload = ((raw as any)?.settings ?? raw ?? {}) as FounderFeatureTogglePayload;

  const explicitCommunityClosed = pickOptionalBoolean(payload, ['communityReporterClosed']);
  const explicitReporterPortalClosed = pickOptionalBoolean(payload, ['reporterPortalClosed']);
  const explicitYouthPulseClosed = pickOptionalBoolean(payload, ['youthPulseSubmissionsClosed']);

  const communityReporterEnabled = pickOptionalBoolean(payload, [
    'communityReporterEnabled',
    'allowNewSubmissions',
  ]);

  const reporterPortalEnabled = pickOptionalBoolean(payload, [
    'reporterPortalEnabled',
    'allowMyStoriesPortal',
    'myStoriesEnabled',
    'myCommunityStoriesEnabled',
    'communityMyStoriesEnabled',
  ]);

  const youthPulseSubmissionsEnabled = pickOptionalBoolean(payload, [
    'youthPulseSubmissionsEnabled',
    'allowYouthPulseSubmissions',
    'youthPulseEnabled',
  ]);

  if ((raw as { ok?: boolean })?.ok === false || (raw as { success?: boolean })?.success === false ||
    (explicitCommunityClosed ?? communityReporterEnabled) === undefined ||
    (explicitReporterPortalClosed ?? reporterPortalEnabled) === undefined ||
    (explicitYouthPulseClosed ?? youthPulseSubmissionsEnabled) === undefined) throw new Error('Founder settings could not be verified.');
  return {
    communityReporterClosed: explicitCommunityClosed ?? (typeof communityReporterEnabled === 'boolean' ? !communityReporterEnabled : false),
    reporterPortalClosed: explicitReporterPortalClosed ?? (typeof reporterPortalEnabled === 'boolean' ? !reporterPortalEnabled : false),
    youthPulseSubmissionsClosed: explicitYouthPulseClosed ?? (typeof youthPulseSubmissionsEnabled === 'boolean' ? !youthPulseSubmissionsEnabled : false),
    updatedAt: typeof payload.updatedAt === 'string' ? payload.updatedAt : undefined,
  };
}

function serializeFounderFeatureTogglePatch(patch: Partial<FounderFeatureToggles>): FounderFeatureTogglePayload {
  const payload: FounderFeatureTogglePayload = {};
  for (const key of ['communityReporterClosed', 'reporterPortalClosed', 'youthPulseSubmissionsClosed'] as const) {
    if (typeof patch[key] === 'boolean') payload[key] = patch[key];
  }
  if (!Object.keys(payload).length) throw new Error('No Founder switch was selected.');
  return payload;
}

function assertFounderFeatureTogglePersistence(
  requestedPatch: Partial<FounderFeatureToggles>,
  persisted: FounderFeatureToggles,
) {
  if (
    typeof requestedPatch.communityReporterClosed === 'boolean'
    && persisted.communityReporterClosed !== requestedPatch.communityReporterClosed
  ) {
    throw new Error('Feature toggle save could not be verified for Community Reporter.');
  }

  if (
    typeof requestedPatch.reporterPortalClosed === 'boolean'
    && persisted.reporterPortalClosed !== requestedPatch.reporterPortalClosed
  ) {
    throw new Error('Feature toggle save could not be verified for Reporter Portal.');
  }

  if (
    typeof requestedPatch.youthPulseSubmissionsClosed === 'boolean'
    && persisted.youthPulseSubmissionsClosed !== requestedPatch.youthPulseSubmissionsClosed
  ) {
    throw new Error('Feature toggle save could not be verified for Youth Pulse Submissions.');
  }
}

export async function getFounderFeatureToggles(): Promise<FounderFeatureToggles> {
  const res = await adminApi.get('/founder/feature-toggles');
  return normalizeFounderFeatureToggles(res.data);
}

export async function patchFounderFeatureToggles(
  patch: Partial<FounderFeatureToggles>, role: unknown
): Promise<FounderFeatureToggles> {
  if (!reporterIsFounder(role)) throw new Error('Only the Founder may change availability.');
  const { data, status } = await adminApi.patch('/founder/feature-toggles', serializeFounderFeatureTogglePatch(patch));
  if (status !== 200 || data?.ok !== true || data.success === false) throw new Error('Founder settings save was not confirmed.');
  assertFounderFeatureTogglePersistence(patch, normalizeFounderFeatureToggles(data));
  const verified = await getFounderFeatureToggles();
  assertFounderFeatureTogglePersistence(patch, verified);
  return verified;
}
