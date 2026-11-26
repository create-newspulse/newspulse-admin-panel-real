import { reporterCanManage, requireReporterContract } from './phase5Contract';

export type DirectoryView = 'active' | 'removed';
export type ReporterType = 'community' | 'journalist';
export const standings = ['active', 'watchlist', 'suspended', 'banned'] as const;
export type ReporterStanding = typeof standings[number];
export const verificationLevels = ['community_default', 'pending', 'verified', 'limited', 'revoked'] as const;
export type VerificationLevel = typeof verificationLevels[number];

export function requireDirectoryManager(role: unknown) {
  requireReporterContract();
  // Callers are mounted under the effective queue grant. The server checks both grants again.
  if (!reporterCanManage(role)) throw Object.assign(new Error('Directory management required.'), { status: 403 });
}

export function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function text(value: unknown) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function counter(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  return allowed.find(item => item === value);
}

export function objectId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f\d]{24}$/i.test(value);
}

export function assertContract(condition: unknown): asserts condition {
  if (!condition) throw new Error('The directory response did not confirm this operation.');
}

export function envelope(value: unknown, flag: 'ok' | 'success') {
  const data = record(value);
  const other = flag === 'ok' ? 'success' : 'ok';
  assertContract(data[flag] === true && (!(other in data) || data[other] === true));
  return data;
}

export function stableId(value: unknown, otherIds: unknown[] = []) {
  assertContract(objectId(value) && otherIds.every(id => id === undefined || id === value));
  return value;
}

export function mailbox(value: unknown) {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+$/i.test(email)
    && email.length <= 254 && email.indexOf('@') <= 64 && !email.includes('..') ? email : null;
}

export function dateText(value: unknown) {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) && Number.isFinite(Date.parse(value)) ? value : null;
}

export const standingLabels: Record<ReporterStanding, string> = {
  active: 'Active', watchlist: 'Watchlist', suspended: 'Suspended', banned: 'Banned',
};
export const verificationLabels: Record<VerificationLevel, string> = {
  community_default: 'Community default', pending: 'Pending verification', verified: 'Verified',
  limited: 'Limited verification', revoked: 'Verification revoked',
};
export function verificationLabel(level?: VerificationLevel, type?: ReporterType) {
  if (level === 'verified' && type === 'journalist') return 'Journalist marked verified in the directory';
  return level ? verificationLabels[level] : 'Verification unavailable';
}
export function standingLabel(value?: ReporterStanding) {
  return value ? standingLabels[value] : 'Standing unavailable';
}
export function typeLabel(value?: ReporterType) {
  return value === 'community' ? 'Community reporter' : value === 'journalist' ? 'Journalist' : 'Type unavailable';
}
