import adminApi from '@/api/adminApi';
import {
  assertContract, counter, envelope, oneOf, record, requireDirectoryManager, stableId, standings, text, verificationLevels,
  type ReporterStanding, type ReporterType, type VerificationLevel,
} from '@/lib/communityReporter/directoryContract';

const base = '/community-reporter';

export async function listJournalistApplications(page: number, role: unknown) {
  requireDirectoryManager(role);
  const limit = 25;
  const data = envelope((await adminApi.get(`${base}/journalist-applications`, { params: { status: 'pending', page, limit } })).data, 'ok');
  const total = counter(data.total);
  assertContract(Array.isArray(data.items) && total !== null && data.page === page && data.limit === limit
    && data.items.length <= limit && data.items.length <= total);
  const items = data.items.map(value => {
    const app = record(value);
    return {
      id: stableId(app._id, [app.id]), name: text(app.name), organization: text(app.organisationName),
      position: text(app.positionTitle), city: text(app.city), state: text(app.state), country: text(app.country),
      reporterType: oneOf(app.reporterType, ['community', 'journalist'] as const),
      verificationLevel: oneOf(app.verificationLevel, verificationLevels), status: oneOf(app.status, standings),
      ethicsStrikes: counter(app.ethicsStrikes),
      beats: Array.isArray(app.beatsProfessional) ? app.beatsProfessional.filter((v): v is string => typeof v === 'string') : [],
    };
  });
  assertContract(new Set(items.map(item => item.id)).size === items.length);
  return { items, total, page, limit };
}

function moderationReceipt(value: unknown, id: string) {
  const data = envelope(value, 'ok');
  const lookup = record(data.lookup);
  assertContract(lookup.kind === 'objectId' && lookup.identifier === id);
  return data;
}

export async function verifyJournalist(id: string, role: unknown) {
  requireDirectoryManager(role);
  const data = moderationReceipt((await adminApi.post(`${base}/journalist-applications/${stableId(id)}/verify`)).data, id);
  const contact = record(data.contact);
  assertContract(stableId(contact._id, [contact.id]) === id && contact.reporterType === 'journalist' && contact.verificationLevel === 'verified');
  return 'Journalist verification flag saved. Account standing was not changed.';
}

export async function rejectJournalist(id: string, role: unknown) {
  requireDirectoryManager(role);
  // This canonical reject receipt contains lookup, not a contact. Unlike the other
  // journalist route it retains the journalist type and does not add a strike.
  const data = moderationReceipt((await adminApi.post(`${base}/journalist-applications/${stableId(id)}/reject`)).data, id);
  if ('contact' in data) {
    const contact = record(data.contact);
    assertContract(stableId(contact._id, [contact.id]) === id && contact.reporterType === 'journalist' && contact.verificationLevel === 'revoked');
  }
  return 'Professional verification revoked. Classification remains journalist; no standing change or ethics strike.';
}

export async function setDirectoryVerification(
  id: string, type: ReporterType, previous: VerificationLevel, next: 'pending' | 'verified' | 'revoked', role: unknown,
) {
  requireDirectoryManager(role);
  assertContract(oneOf(type, ['community', 'journalist']) && oneOf(previous, verificationLevels)
    && oneOf(next, ['pending', 'verified', 'revoked']) && previous !== next);
  if (type === 'journalist') {
    if (next === 'verified') return verifyJournalist(id, role);
    if (next === 'revoked') return rejectJournalist(id, role);
  }
  const data = moderationReceipt((await adminApi.post(`${base}/reporters/${stableId(id)}/status`, { verificationLevel: next })).data, id);
  const contact = record(data.contact);
  assertContract(stableId(contact._id, [contact.id]) === id && contact.verificationLevel === next && contact.reporterType === type);
  return `Directory verification set to ${next}. Classification and account standing were not changed.`;
}

export async function setReporterStanding(id: string, previous: ReporterStanding, next: ReporterStanding, generation: number | null, role: unknown) {
  requireDirectoryManager(role);
  assertContract(oneOf(previous, standings) && oneOf(next, standings) && next !== previous);
  const data = moderationReceipt((await adminApi.post(`${base}/reporters/${stableId(id)}/status`, { status: next })).data, id);
  const contact = record(data.contact);
  assertContract(stableId(contact._id, [contact.id]) === id && contact.status === next);
  const version = counter(contact.portalAuthVersion);
  // updateReporterStanding can update a legacy row without a stored generation.
  // The endpoint does not return a count of revoked sessions or prove row cleanup.
  return {
    standing: next,
    generationAdvanced: version !== null && generation !== null && counter(generation) !== null && version > generation,
    // An active standing is not a promise that sign-in is enabled.
    portalDisabled: contact.portalAccessEnabled === false,
  };
}

export async function addReporterStrike(id: string, previous: number, role: unknown) {
  requireDirectoryManager(role);
  assertContract(counter(previous) !== null);
  const data = moderationReceipt((await adminApi.post(`${base}/reporters/${stableId(id)}/status`, { addStrike: true })).data, id);
  const contact = record(data.contact);
  assertContract(stableId(contact._id, [contact.id]) === id && counter(contact.ethicsStrikes) === previous + 1);
  return 'One ethics strike added. Standing and professional verification were not changed.';
}
