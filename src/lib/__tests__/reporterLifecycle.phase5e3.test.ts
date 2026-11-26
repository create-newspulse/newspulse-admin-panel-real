import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fetchCommunityStories, type CommunityStoriesQuery } from '../communityReporter/api';
import { decideSubmission, fetchCommunitySubmissionById, listCommunityReporterQueue } from '@/api/adminCommunityReporterApi';
import { listReporterStoriesForAdmin } from '../community';
import { listReporterStoriesForContact } from '../api/reporterDirectory';
import { updateCommunityReporterSettings } from '../api/communityReporterSettings';
import { useVerifiedReporterFixture } from '@/tests/verifiedReporterBackend';

const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() }));
vi.mock('@/lib/adminApi', () => ({ adminApi: http }));
vi.mock('@/lib/api', () => ({ adminApi: http }));
useVerifiedReporterFixture();
beforeEach(() => { vi.resetAllMocks(); vi.stubEnv('VITE_COMMUNITY_REPORTER_CONTRACT', 'phase5ab'); });
afterEach(() => vi.unstubAllEnvs());

const id = 'a'.repeat(24), article = 'b'.repeat(24), contact = 'c'.repeat(24);
const base = `/community-reporter/submissions/${id}`;
const submitted = { id, headline: 'Released story', body: 'Complete synthetic body', category: 'Civic Issue', status: 'SUBMITTED' };
const selected = (row: typeof submitted, publicationStatus: string, publicUrl: string | null) => ({
  ...row, reviewStatus: row.status, sourceType: 'community', isDeleted: false, publicationStatus,
  linkedArticleId: row.status === 'APPROVED' ? article : null, isPublished: publicUrl !== null, publicUrl,
});

it('keeps one durable submission separate from the edited CMS source and its changing public editions', async () => {
  // Upstream snapshots, not an owner implementation: Admin never gets the working DTO or forwards consent.
  const ownerSave = { ok: true, created: true, item: { id, reviewStatus: 'DRAFT' } };
  let released: typeof submitted | null = null;
  let cms: { id: string; title: string; editions: string[]; publishedAt: string | null } | null = null;
  let publicationStatus = 'not_published';
  const readerUrl = () => cms?.editions.length ? `/api/public/news/${'d'.repeat(24)}?lang=en` : null;
  http.get.mockImplementation(async (path: string, config?: { params?: CommunityStoriesQuery }) => {
    const p = config?.params ?? {}, page = p.page ?? 1, limit = p.limit ?? 25;
    const rows = released ? [released] : [];
    if (path === base) {
      if (!released) throw { response: { status: 404 } };
      return { status: 200, data: { success: true, submission: released } };
    }
    if (path === '/community-reporter/queue') {
      const items = rows.filter(r => r.status === 'SUBMITTED');
      return { status: 200, data: { ok: true, items, meta: { statusFilter: p.status, page, limit, total: items.length } } };
    }
    if (path === `/community-reporter/contacts/${contact}/stories`) return { data: { success: true, items: rows, total: rows.length, page, limit } };
    if (path !== '/community/my-stories') throw new Error('Unexpected Admin read');
    const items = rows.filter(r => (!p.publicationStatus || p.publicationStatus === publicationStatus) &&
      (!p.status || (p.status === 'pending' ? r.status === 'SUBMITTED' : p.status.toUpperCase() === r.status)))
      .map(r => selected(r, publicationStatus, readerUrl()));
    return { data: { ok: true, items, total: items.length, page, limit, pages: 1 } };
  });
  let receiptCreated = true;
  http.post.mockImplementation(async (path, body) => {
    expect([path, body]).toEqual([`${base}/decision`, { decision: 'approve' }]);
    return { status: 200, data: { ok: true, success: true, created: receiptCreated, articleId: article,
      submission: { ...submitted, status: 'APPROVED', linkedArticleId: article } } };
  });
  const cohorts = async () => Promise.all(([
    {}, { status: 'pending' }, { status: 'approved' }, { publicationStatus: 'draft' }, { publicationStatus: 'published' },
  ] as const).map(async q => (await fetchCommunityStories(q)).total));
  const queue = () => listCommunityReporterQueue({ status: 'pending', page: 1, limit: 20 });
  // First save, identical replay/edit, and a refused final request all leave editorial snapshots empty.
  for (const ownerResponse of [ownerSave, { ok: true, item: { id, reviewStatus: 'DRAFT' } }, { ok: false, code: 'VALIDATION_FAILED' }]) {
    expect(await cohorts()).toEqual([0, 0, 0, 0, 0]);
    expect((await queue()).items).toEqual([]); expect((await listReporterStoriesForAdmin(contact)).total).toBe(0);
    if (ownerResponse.ok) await expect(fetchCommunitySubmissionById(id)).rejects.toMatchObject({ response: { status: 404 } });
  }
  // This is the server response after the reporter's valid, explicit final submit, not an Admin writer.
  released = { ...submitted, id: ownerSave.item.id };
  expect(await cohorts()).toEqual([1, 1, 0, 0, 0]);
  expect((await queue()).items.map(r => r.id)).toEqual([ownerSave.item.id]);
  expect((await listReporterStoriesForAdmin(contact)).items.map(r => r.id)).toEqual([ownerSave.item.id]);
  expect(http.post).not.toHaveBeenCalled();
  const source = await fetchCommunitySubmissionById(ownerSave.item.id);
  const first = await decideSubmission(source, 'approve');
  expect(first).toMatchObject({ created: true, articleId: article, story: { id: ownerSave.item.id } });
  released = { ...submitted, status: first.story.status };
  publicationStatus = 'draft'; cms = { id: article, title: 'Human edit in Draft Desk', editions: [], publishedAt: null };
  receiptCreated = false;
  expect(await cohorts()).toEqual([1, 0, 1, 1, 0]);
  const repeat = async () => {
    const before = JSON.stringify(cms);
    expect(await decideSubmission(first.story, 'approve')).toMatchObject({ created: false, articleId: article });
    expect(JSON.stringify(cms)).toBe(before);
  };
  await repeat();
  // Separate CMS publisher supplies the live state; Admin counts the server's one submission, not the three editions.
  publicationStatus = 'published'; cms.editions = ['en', 'hi', 'gu']; cms.publishedAt = '2026-02-02T12:00:00.000Z';
  await repeat(); expect(await cohorts()).toEqual([1, 0, 1, 0, 1]);
  expect((await fetchCommunityStories({ publicationStatus: 'published' })).items).toMatchObject([{ id, publicUrl: readerUrl() }]);
  publicationStatus = 'unpublished'; cms.editions = [];
  expect(await cohorts()).toEqual([1, 0, 1, 0, 0]);
  expect((await fetchCommunityStories({ publicationStatus: 'unpublished' })).items).toMatchObject([{ id, publicUrl: null, linkedArticleId: article }]);
  expect(http.post.mock.calls).toEqual(Array(3).fill([`${base}/decision`, { decision: 'approve' }]));
  expect(http.patch).not.toHaveBeenCalled(); expect(http.put).not.toHaveBeenCalled(); expect(http.delete).not.toHaveBeenCalled();
});

it('withholds all sensitive transport even with a syntactically valid session and the old 5A/5B flag', async () => {
  vi.stubGlobal('__NP_REPORTER_VERIFIED_ADMIN_ORIGIN__', '');
  await expect(fetchCommunitySubmissionById(id)).rejects.toThrow(/unavailable/i);
  await expect(fetchCommunityStories()).rejects.toThrow(/unavailable/i);
  await expect(listReporterStoriesForAdmin(contact)).rejects.toThrow(/unavailable/i);
  await expect(updateCommunityReporterSettings({ myStoriesEnabled: false }, 'founder')).rejects.toThrow(/unavailable/i);
  expect(http.get).not.toHaveBeenCalled(); expect(http.put).not.toHaveBeenCalled(); expect(http.post).not.toHaveBeenCalled();
});

it('does not disclose an unexplained positive total on an empty first page of the queue or either history reader', async () => {
  http.get.mockResolvedValueOnce({ status: 200, data: { ok: true, items: [], meta: { page: 1, limit: 20, statusFilter: 'pending', total: 1 } } })
    .mockResolvedValue({ data: { success: true, items: [], total: 1, page: 1, limit: 25 } });
  await expect(listCommunityReporterQueue({ status: 'pending', page: 1, limit: 20 })).rejects.toThrow();
  await expect(listReporterStoriesForContact(contact, 'founder')).rejects.toThrow();
  await expect(listReporterStoriesForAdmin(contact)).rejects.toThrow();
  expect(http.get.mock.calls.map(([path]) => path)).toEqual(['/community-reporter/queue', ...Array(2).fill(`/community-reporter/contacts/${contact}/stories`)]);
});
