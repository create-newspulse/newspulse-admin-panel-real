import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useVerifiedReporterFixture } from '@/tests/verifiedReporterBackend';
import {
  changeDirectoryVisibility, correctDirectoryMailbox, getDirectoryProfile, listReporterContacts,
  patchDirectoryProfile, reassignDirectoryStories, updateReporterContactNotes,
} from '../api/reporterDirectory';
import { addReporterStrike, listJournalistApplications, rejectJournalist, setDirectoryVerification, setReporterStanding, verifyJournalist } from '../api/communityAdmin';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
useVerifiedReporterFixture();
vi.mock('@/api/adminApi', () => ({ default: api }));
const id = 'a'.repeat(24), other = 'b'.repeat(24);
const root = '/community-reporter/contacts';
const role = 'admin';
const row = { id, contactId: id, directoryStatus: 'active', rawStatus: 'watchlist', name: 'Directory A', email: 'before@example.test' };
const portal = { lastLoginAt: null, authVersion: 0, pendingEmail: null, pendingEmailRequestedAt: null };
const lookup = { kind: 'objectId', identifier: id };
function detail(item: Record<string, unknown> = row, portalData: Record<string, unknown> = portal) {
  return { success: true, item, profile: { id, reporterKey: item.email, email: item.email, contact: { email: item.email, notes: null }, portal: portalData } };
}
async function load(data = detail()) {
  api.get.mockResolvedValueOnce({ data });
  return getDirectoryProfile(id, role);
}

beforeEach(() => { vi.resetAllMocks(); vi.stubEnv('VITE_COMMUNITY_REPORTER_CONTRACT', 'phase5ab'); });
afterEach(() => vi.unstubAllEnvs());

describe('persisted directory identity', () => {
  it('keeps exact standing and validates only first-class public counts/verification, without merging rows by email', async () => {
    const items = [
      { ...row, status: 'active', approvedStories: 6, publishedStories: 0, verification: 'limited' },
      { ...row, id: other, contactId: other, rawStatus: 'suspended', district: null, talukaName: 'Not a district', emailVerified: true,
        verification: 'unverified_but_approved', approvedStories: 4, stats: { publishedStories: 40 }, publishedAt: 'yesterday', linkedArticleId: id },
    ];
    api.get.mockResolvedValue({ data: { success: true, items, total: 400, viewCount: 400, page: 1, limit: 2 } });
    const list = await listReporterContacts({ limit: 2 }, { role });
    expect(list.rows).toHaveLength(2);
    expect(list.rows[0]).toMatchObject({ status: 'watchlist', publishedStories: 0, approvedStories: 6, verificationLevel: 'limited' });
    expect(list.rows[1]).toMatchObject({ status: 'suspended', approvedStories: 4, publishedStories: null, verificationLevel: undefined, district: null });
    expect(list.stats.totalReporters).toBeNull();
    expect(list.total).toBe(400);
    expect(api.get).toHaveBeenCalledTimes(1);
  });

  it('does not turn a degraded 200 empty directory or unbound identity into an empty successful result', async () => {
    api.get.mockResolvedValueOnce({ data: { ok: true, success: true, total: 0, page: 1, limit: 25, items: [], stats: { totalReporters: 0 } } });
    await expect(listReporterContacts({}, { role })).rejects.toThrow();
    await expect(load(detail({ ...row, contactId: other }))).rejects.toThrow();
    await expect(getDirectoryProfile(row.email, role)).rejects.toThrow();
    expect(api.get).toHaveBeenCalledTimes(2);
  });

  it('blocks private API calls before transport without management or exact deployment agreement', async () => {
    for (const denied of [null, 'editor', 'admin_delegate']) {
      await expect(listReporterContacts({}, { role: denied })).rejects.toMatchObject({ status: 403 });
      await expect(listJournalistApplications(1, denied)).rejects.toMatchObject({ status: 403 });
      await expect(updateReporterContactNotes(id, 'internal', denied)).rejects.toMatchObject({ status: 403 });
      await expect(reassignDirectoryStories(id, other, denied)).rejects.toMatchObject({ status: 403 });
    }
    vi.stubEnv('VITE_COMMUNITY_REPORTER_CONTRACT', ' phase5ab');
    await expect(rejectJournalist(id, 'founder')).rejects.toThrow();
    await expect(changeDirectoryVisibility('delete', [id], 'removed', role, true)).rejects.toThrow();
    expect(api.get).not.toHaveBeenCalled(); expect(api.patch).not.toHaveBeenCalled(); expect(api.post).not.toHaveBeenCalled();
  });

  it('patches only changed directory fields and never writes a mailbox or standing snapshot', async () => {
    const profile = await load();
    api.patch.mockResolvedValueOnce({ data: detail({ ...row, name: 'Corrected name' }) });
    const result = await patchDirectoryProfile(profile, { name: 'Corrected name', city: '' }, role);
    expect(api.patch).toHaveBeenCalledWith(`${root}/${id}`, { name: 'Corrected name' });
    expect(result.row.name).toBe('Corrected name');
    await expect(patchDirectoryProfile(profile, { email: row.email } as never, role)).rejects.toThrow();
    api.patch.mockResolvedValueOnce({ data: detail() });
    await expect(patchDirectoryProfile(profile, { name: 'Changed' }, role)).rejects.toThrow();
    api.patch.mockResolvedValueOnce({ data: detail() });
    await expect(updateReporterContactNotes(id, 'not reflected', role)).rejects.toThrow();
    expect(api.patch).toHaveBeenLastCalledWith(`${root}/${id}`, { notes: 'not reflected' });
  });

  it('distinguishes established, ambiguous, and server-checkable mailbox histories without treating DTO defaults as proof', async () => {
    const registered = await load(detail(row, { ...portal, lastLoginAt: '2026-01-02T12:00:00.000Z' }));
    expect(registered.mailboxEvidence).toBe('established');
    await expect(correctDirectoryMailbox(registered, 'new@example.test', role)).rejects.toThrow();
    for (const fields of [{}, { ...portal, authVersion: '0' }, { ...portal, pendingEmail: 'pending@example.test' }, { ...portal, lastLoginAt: 'bad-date' }]) {
      const ambiguous = await load(detail(row, fields));
      expect(ambiguous.mailboxEvidence).toBe('ambiguous');
      await expect(correctDirectoryMailbox(ambiguous, 'new@example.test', role)).rejects.toThrow();
    }
    expect(api.patch).not.toHaveBeenCalled();
    const profile = await load();
    expect(profile.mailboxEvidence).toBe('server-check-required');
    const corrected = detail({ ...row, email: 'new@example.test' }, { ...portal, authVersion: 1 });
    api.patch.mockResolvedValueOnce({ data: corrected });
    expect((await correctDirectoryMailbox(profile, ' NEW@example.test ', role)).generation).toBe(1);
    expect(api.patch).toHaveBeenCalledWith(`${root}/${id}`, { email: 'new@example.test' });
    api.patch.mockResolvedValueOnce({ data: detail({ ...row, email: 'new@example.test' }) });
    await expect(correctDirectoryMailbox(profile, 'new@example.test', role)).rejects.toThrow();
  });

  it.each(['VERIFIED_EMAIL_CHANGE_REQUIRED', 'EMAIL_ALREADY_IN_USE', 'CONTACT_CHANGED'])('surfaces %s without a retry, merge or alias', async code => {
    const profile = await load();
    const refusal = { response: { status: 409, data: { code } } };
    api.patch.mockRejectedValueOnce(refusal);
    await expect(correctDirectoryMailbox(profile, 'new@example.test', role)).rejects.toBe(refusal);
    expect(api.patch).toHaveBeenCalledTimes(1); expect(api.post).not.toHaveBeenCalled();
  });

  it('requires both reassignment IDs and both actual modified counts; a verified zero is not a missing count', async () => {
    const receipt = { success: true, fromId: id, toId: other, reassigned: { reporterIdMatches: 0, emailMatches: 2 } };
    api.post.mockResolvedValueOnce({ data: receipt });
    await expect(reassignDirectoryStories(id, other, role)).resolves.toEqual({ direct: 0, emailMatches: 2 });
    expect(api.post).toHaveBeenCalledWith(`${root}/${id}/reassign-stories`, { toContactId: other });
    for (const invalid of [{ ...receipt, toId: id }, { ...receipt, reassigned: { reporterIdMatches: '2' } }, { ...receipt, ok: false }]) {
      api.post.mockResolvedValueOnce({ data: invalid });
      await expect(reassignDirectoryStories(id, other, role)).rejects.toThrow();
    }
    await expect(reassignDirectoryStories(id, id, role)).rejects.toThrow();
    await expect(reassignDirectoryStories(id, 'destination@example.test', role)).rejects.toThrow();
    expect(api.post).toHaveBeenCalledTimes(4);
  });
});

describe('directory and moderation receipts', () => {
  it('sends only contact IDs and explicit confirmation; distinguishes applied, skipped and uncertain results', async () => {
    await expect(changeDirectoryVisibility('delete', [id], 'active', role, true)).rejects.toThrow();
    await expect(changeDirectoryVisibility('delete', [id], 'removed', role)).rejects.toThrow();
    expect(api.post).not.toHaveBeenCalled();
    await expect(changeDirectoryVisibility('delete', [id, other], 'removed', role, true)).rejects.toThrow();
    expect(api.delete).not.toHaveBeenCalled();
    const data = { success: true, mode: 'hard', deletedId: id, bypassedHiddenRequirement: false };
    api.delete.mockResolvedValueOnce({ status: 200, data });
    await expect(changeDirectoryVisibility('delete', [id], 'removed', role, true)).resolves.toEqual({ applied: 1, skipped: 0 });
    expect(api.delete).toHaveBeenCalledWith(`${root}/${id}/permanent`, { data: { ids: [id], confirmPermanentDelete: true } });
    for (const invalid of [{ ...data, deletedId: other }, { ...data, bypassedHiddenRequirement: true }]) {
      api.delete.mockResolvedValueOnce({ status: 200, data: invalid });
      await expect(changeDirectoryVisibility('delete', [id], 'removed', role, true)).rejects.toThrow();
    }
  });

  it('handles active/watchlist/suspended/banned independently and distinguishes generation invalidation from an unconfirmed legacy result', async () => {
    for (const [previous, next] of [['active', 'watchlist'], ['watchlist', 'suspended'], ['suspended', 'banned'], ['banned', 'active']] as const) {
      api.post.mockResolvedValueOnce({ data: { ok: true, lookup, contact: { _id: id, status: next, portalAuthVersion: 2 } } });
      await expect(setReporterStanding(id, previous, next, 1, role)).resolves.toMatchObject({ standing: next, generationAdvanced: true });
      expect(api.post).toHaveBeenLastCalledWith(`/community-reporter/reporters/${id}/status`, { status: next });
    }
    api.post.mockResolvedValueOnce({ data: { ok: true, lookup, contact: { _id: id, status: 'suspended' } } });
    await expect(setReporterStanding(id, 'active', 'suspended', 0, role)).resolves.toMatchObject({ generationAdvanced: false });
    api.post.mockResolvedValueOnce({ data: { ok: true, lookup, contact: { _id: id, status: 'active', portalAuthVersion: 3 } } });
    await expect(setReporterStanding(id, 'active', 'suspended', 1, role)).rejects.toThrow();
  });

  it('requires identity-bound journalist receipts; uses the revoke-without-strike route and never sends standing to verify', async () => {
    api.post.mockResolvedValueOnce({ data: { ok: true, lookup, contact: { _id: id, reporterType: 'journalist', verificationLevel: 'verified', status: 'suspended' } } });
    await expect(verifyJournalist(id, role)).resolves.toMatch(/standing was not changed/);
    expect(api.post).toHaveBeenLastCalledWith(`/community-reporter/journalist-applications/${id}/verify`);
    api.post.mockResolvedValueOnce({ data: { ok: true, lookup } });
    await expect(rejectJournalist(id, role)).resolves.toMatch(/remains journalist; no standing change or ethics strike/);
    expect(api.post).toHaveBeenLastCalledWith(`/community-reporter/journalist-applications/${id}/reject`);
    api.post.mockResolvedValueOnce({ data: { ok: true, lookup: { ...lookup, identifier: other } } });
    await expect(rejectJournalist(id, role)).rejects.toThrow();
    api.post.mockResolvedValueOnce({ data: { ok: true, lookup, contact: { _id: id, ethicsStrikes: 0 } } });
    await expect(addReporterStrike(id, 0, role)).rejects.toThrow();
  });

  it('keeps a community verification change separate from a journalist classification or standing change', async () => {
    api.post.mockResolvedValueOnce({ data: { ok: true, lookup, contact: { _id: id, verificationLevel: 'verified', reporterType: 'community', status: 'banned' } } });
    await expect(setDirectoryVerification(id, 'community', 'community_default', 'verified', role)).resolves.toMatch(/Classification and account standing were not changed/);
    expect(api.post).toHaveBeenCalledWith(`/community-reporter/reporters/${id}/status`, { verificationLevel: 'verified' });
    api.post.mockResolvedValueOnce({ data: { ok: true, lookup, contact: { _id: id, verificationLevel: 'verified', reporterType: 'journalist' } } });
    await expect(setDirectoryVerification(id, 'community', 'pending', 'verified', role)).rejects.toThrow();
  });
});
