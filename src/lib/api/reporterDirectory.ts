import adminApi from '@/api/adminApi';
import { requireEditorialSubmission } from '@/lib/communityReporter/editorialScope';
import { pageCountMatches, readPage } from '@/lib/communityReporter/api';
import {
  assertContract, counter, dateText, envelope, mailbox, objectId, oneOf, record, requireDirectoryManager,
  stableId, standings, text, verificationLevels, type DirectoryView, type ReporterStanding,
  type ReporterType, type VerificationLevel,
} from '@/lib/communityReporter/directoryContract';

const contacts = '/community-reporter/contacts';
const contactPath = (id: string) => `${contacts}/${stableId(id)}`;
const directoryViews = ['active', 'removed'] as const;

export interface ReporterContact {
  id: string;
  contactId: string;
  directoryStatus?: DirectoryView;
  status?: ReporterStanding;
  verificationLevel?: VerificationLevel;
  reporterType?: ReporterType;
  name: string | null;
  email: string | null;
  phone: string | null;
  city: string | null;
  district: string | null;
  state: string | null;
  country: string | null;
  area: string | null;
  areaType: string | null;
  primaryBeat: string | null;
  totalStories: number | null;
  approvedStories: number | null;
  pendingStories: number | null;
  rejectedStories: number | null;
  withdrawnStories: number | null;
  publishedStories: number | null;
  lastStoryAt: string | null;
}

function directoryRow(input: unknown): ReporterContact {
  const row = record(input);
  const id = stableId(row.contactId, [row.reporterContactId, row.id, row._id]);
  // Only the canonical compact directory row supplies these live counters. Never
  // enrich from submissions, take a max with stored stats or count a draft link.
  return {
    id, contactId: id,
    directoryStatus: oneOf(row.directoryStatus, directoryViews),
    status: oneOf(row.rawStatus, standings),
    verificationLevel: oneOf(row.verification, verificationLevels),
    reporterType: oneOf(row.reporterType, ['community', 'journalist'] as const),
    name: text(row.name), email: text(row.email), phone: text(row.phone),
    city: text(row.city), district: text(row.district), state: text(row.state), country: text(row.country),
    area: text(row.area), areaType: text(row.areaType), primaryBeat: text(row.primaryBeat),
    totalStories: counter(row.totalStories), pendingStories: counter(row.pendingStories),
    approvedStories: counter(row.approvedStories), rejectedStories: counter(row.rejectedStories),
    withdrawnStories: counter(row.withdrawnStories), publishedStories: counter(row.publishedStories),
    lastStoryAt: dateText(row.lastStoryAt),
  };
}

export interface DirectoryQuery {
  page?: number; limit?: number; q?: string; country?: string; state?: string; district?: string;
  city?: string; verification?: VerificationLevel; type?: ReporterType; missingPhone?: true; missingLocation?: true;
}

export interface ReporterContactListResponse {
  rows: ReporterContact[]; items: ReporterContact[]; total: number; page: number; limit: number;
  stats: {
    totalReporters: number | null; activeCount: number | null; removedCount: number | null;
    verified: number | null; missingPhone: number | null; missingLocation: number | null;
    activeThisMonth: number | null; newThisMonth: number | null;
  };
}

export async function listReporterContacts(
  query: DirectoryQuery = {}, options: { role?: unknown; view?: DirectoryView } = {},
): Promise<ReporterContactListResponse> {
  requireDirectoryManager(options.role);
  const view = options.view ?? 'active';
  const { page = 1, limit: requested = 25, q, state, city, district, country, type, verification, missingPhone, missingLocation } = query;
  const limit = Math.min(requested, 200);
  const res = await adminApi.get(view === 'removed' ? `${contacts}/removed` : contacts, {
    params: { page, limit, directoryState: view, q, locationState: state, city, district, country, type, verification, missingPhone, missingLocation },
  });
  const data = envelope(res.data, 'success');
  const total = counter(data.total);
  // The backend also has a degraded HTTP 200 empty list while Mongo is offline.
  // It has no viewCount; that payload is not evidence of an empty directory.
  assertContract(Array.isArray(data.items) && total !== null && data.viewCount === total
    && data.page === page && data.limit === limit && pageCountMatches(total, data.items.length, page, limit));
  const rows = data.items.map(directoryRow);
  assertContract(new Set(rows.map(row => row.id)).size === rows.length
    && rows.every(row => row.directoryStatus === view));
  return {
    rows, items: rows, total, page, limit,
    stats: {
      totalReporters: counter(data.totalCount), activeCount: counter(data.activeCount), removedCount: counter(data.removedCount),
      verified: counter(data.verifiedCount), missingPhone: counter(data.missingPhoneCount), missingLocation: counter(data.missingLocationCount),
      activeThisMonth: counter(data.activeThisMonth), newThisMonth: counter(data.newThisMonth),
    },
  };
}

type MailboxEvidence = 'established' | 'server-check-required' | 'ambiguous';
export interface DirectoryProfile {
  row: ReporterContact;
  notes: string | null;
  whatsapp: string | null;
  coverageScope: string | null;
  languages: string[];
  organization: string | null;
  position: string | null;
  tasks: { title: string | null; status: string | null }[] | null;
  activity: { message: string | null; at: string | null }[] | null;
  loginAt: string | null;
  generation: number | null;
  mailboxEvidence: MailboxEvidence;
}

function parseProfile(body: unknown, expectedId: string): DirectoryProfile {
  const data = envelope(body, 'success');
  const row = directoryRow(data.item);
  const profile = record(data.profile);
  const contact = record(profile.contact);
  const portal = record(profile.portal);
  const coverage = record(profile.coverage);
  assertContract(row.id === expectedId && profile.id === expectedId);
  const generation = counter(portal.authVersion);
  const loginAt = dateText(portal.lastLoginAt);
  const email = mailbox(row.email);
  const alias = profile.reporterKey;
  // The read DTO defaults absent timestamps and generations. Even explicit null
  // here cannot prove that an account never signed in. PATCH checks persisted
  // fields, aliases, sessions, owner witnesses and a competing first login.
  const mayRequestCorrection = portal.lastLoginAt === null && generation !== null && portal.pendingEmail === null
    && portal.pendingEmailRequestedAt === null && email !== null && mailbox(contact.email) === email && mailbox(profile.email) === email
    && (alias === null || (typeof alias === 'string' && (!alias.includes('@') || mailbox(alias) === email)));
  return {
    row, notes: text(contact.notes), whatsapp: text(contact.whatsapp), generation, loginAt,
    mailboxEvidence: loginAt ? 'established' : mayRequestCorrection ? 'server-check-required' : 'ambiguous',
    coverageScope: text(coverage.scope), organization: text(coverage.organisationName), position: text(coverage.positionTitle),
    languages: Array.isArray(coverage.coverageLanguages) ? coverage.coverageLanguages.filter((v): v is string => typeof v === 'string') : [],
    tasks: Array.isArray(profile.tasks) ? profile.tasks.map(t => ({ title: text(record(t).title), status: text(record(t).status) })) : null,
    activity: Array.isArray(profile.activity) ? profile.activity.map(a => ({ message: text(record(a).message), at: dateText(record(a).createdAt) })) : null,
  };
}

export async function getDirectoryProfile(id: string, role: unknown) {
  requireDirectoryManager(role);
  return parseProfile((await adminApi.get(contactPath(id))).data, id);
}

export const profileFields = ['name', 'phone', 'city', 'district', 'state', 'country', 'area', 'primaryBeat'] as const;
type ProfileField = typeof profileFields[number];
export type ProfileEdits = Partial<Record<ProfileField, string>>;

export async function patchDirectoryProfile(current: DirectoryProfile, edits: ProfileEdits, role: unknown) {
  requireDirectoryManager(role);
  const changes: ProfileEdits = {};
  for (const [key, raw] of Object.entries(edits)) {
    const field = oneOf(key, profileFields);
    assertContract(field && typeof raw === 'string');
    const value = field === 'phone' ? raw.replace(/\s+/g, '') : raw.trim();
    assertContract(field !== 'phone' || !value || (/^[+\d()\-]+$/.test(value) && value.replace(/\D/g, '').length >= 7 && /[1-9]/.test(value)));
    if (value !== (current.row[field] ?? '')) changes[field] = value;
  }
  assertContract(Object.keys(changes).length > 0);
  const res = await adminApi.patch(contactPath(current.row.id), changes);
  const result = parseProfile(res.data, current.row.id);
  for (const field of profileFields) {
    if (changes[field] !== undefined) {
      assertContract(Object.hasOwn(record(record(res.data).item), field) && result.row[field] === (changes[field] || null));
    }
  }
  return result;
}

export async function correctDirectoryMailbox(current: DirectoryProfile, destination: string, role: unknown) {
  requireDirectoryManager(role);
  const email = mailbox(destination);
  assertContract(current.mailboxEvidence === 'server-check-required' && current.generation !== null
    && email !== null && email !== mailbox(current.row.email));
  const res = await adminApi.patch(contactPath(current.row.id), { email });
  const result = parseProfile(res.data, current.row.id);
  assertContract(result.row.email === email && result.mailboxEvidence === 'server-check-required'
    && result.generation !== null && result.generation > current.generation);
  return result;
}

export async function updateReporterContactNotes(id: string, value: string, role: unknown) {
  requireDirectoryManager(role);
  assertContract(typeof value === 'string');
  const notes = value.trim();
  const res = await adminApi.patch(contactPath(id), { notes });
  const result = parseProfile(res.data, id);
  const returned = record(record(record(res.data).profile).contact);
  assertContract(returned.notes === (notes || null));
  return result;
}

export async function reassignDirectoryStories(fromId: string, toContactId: string, role: unknown) {
  requireDirectoryManager(role);
  assertContract(objectId(fromId) && objectId(toContactId) && fromId.toLowerCase() !== toContactId.toLowerCase());
  const data = envelope((await adminApi.post(`${contactPath(fromId)}/reassign-stories`, { toContactId })).data, 'success');
  const moved = record(data.reassigned);
  const direct = counter(moved.reporterIdMatches);
  const emailMatches = counter(moved.emailMatches);
  assertContract(data.fromId === fromId && data.toId === toContactId && direct !== null && emailMatches !== null);
  return { direct, emailMatches };
}

export async function previewDirectoryRebuild(role: unknown) {
  requireDirectoryManager(role);
  // The existing maintenance writer groups historical records by email; it has no per-contact ambiguity receipt.
  const data = envelope((await adminApi.post(`${contacts}/rebuild`, { dryRun: true })).data, 'success');
  const scanned = counter(data.scannedSubmissions), groups = counter(data.uniqueReporters), skipped = counter(data.skippedNoEmail);
  assertContract(scanned !== null && groups !== null && skipped !== null && data.upserted === 0 &&
    data.contactsCreatedOrUpdated === 0 && data.profileEnriched === 0);
  return { scanned, groups, skipped };
}

type DirectoryBulkAction = 'hide' | 'restore' | 'delete';

export async function changeDirectoryVisibility(
  action: DirectoryBulkAction, ids: string[], view: DirectoryView, role: unknown, confirmPermanentDelete?: true,
) {
  requireDirectoryManager(role);
  assertContract((action === 'hide' ? view === 'active' : view === 'removed') && (action !== 'delete' || confirmPermanentDelete === true));
  if (ids.length !== 1) throw new Error('Select one directory contact. Bulk mutations are not available.');
  const id = stableId(ids[0]);
  const res = action === 'delete' ? await adminApi.delete(`${contactPath(id)}/permanent`, { data: { ids: [id], confirmPermanentDelete: true } }) :
    await adminApi.post(`${contactPath(id)}/${action === 'hide' ? 'remove-from-directory' : 'restore'}`);
  const data = envelope(res.data, 'success');
  assertContract(res.status === 200 && (action === 'delete'
    ? data.mode === 'hard' && data.deletedId === id && data.bypassedHiddenRequirement === false
    : data.id === id && data.status === (action === 'hide' ? 'removed' : 'active') && data.directoryStatus === data.status &&
      (action !== 'hide' || (data.hidden === true && data.removed === true))));
  return { applied: 1, skipped: 0 };
}

export async function listReporterStoriesForContact(id: string, role: unknown, page = 1) {
  requireDirectoryManager(role);
  const limit = 25;
  const data = envelope((await adminApi.get(`${contactPath(id)}/stories`, { params: { page, limit } })).data, 'success');
  return readPage(data, page, limit, value => {
    requireEditorialSubmission(value);
    const raw = record(value);
    // This endpoint's approvalState guesses from status and has no public-edition evidence.
    return { id: stableId(raw.id), headline: text(raw.headline), status: text(raw.status), createdAt: dateText(raw.createdAt) };
  });
}
