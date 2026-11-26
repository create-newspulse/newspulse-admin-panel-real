import type { ReactElement } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchCommunityStories, type CommunityStoriesQuery } from '@/lib/communityReporter/api';
import { fetchCommunityStats } from '@/lib/communityAdminApi';
import { listReporterStoriesForAdmin } from '@/lib/community';
import { performDeskAction } from '@/lib/api/communityStoryDeskActions';
import { deskQuery, initialFilters, presetRange } from '@/components/community/StoryDeskFilters';
import MyCommunityStories from '../MyCommunityStories';
import ReporterStoriesAdmin from '../ReporterStoriesAdmin';
import ReporterPortal from '../ReporterPortal';
import CommunityHome from '../CommunityHome';
import { useVerifiedReporterFixture } from '@/tests/verifiedReporterBackend';

useVerifiedReporterFixture();

const stub = vi.hoisted(() => ({
  get: vi.fn(), post: vi.fn(), del: vi.fn(), ok: vi.fn(), err: vi.fn(), role: 'admin',
  cms: { canManageNews: false, canReadOwnDrafts: false },
}));
vi.mock('@/lib/adminApi', () => ({ adminApi: { get: stub.get, post: stub.post, delete: stub.del } }));
vi.mock('@/lib/api', () => ({ apiUrl: (p: string) => p.replace(/^\/api\//, '/admin-api/') }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'fixture-staff', role: stub.role } }) }));
vi.mock('@/hooks/useEditorialAccess', () => ({ useEditorialAccess: () => stub.cms }));
vi.mock('@/components/ui/toast-bridge', () => ({ useNotify: () => ({ ok: stub.ok, err: stub.err }) }));

const id = '111111111111111111111111';
const editionId = '222222222222222222222222';
const contactId = '333333333333333333333333';
const url = `/api/public/news/${editionId}?lang=gu`;
const at = '2026-11-24T08:00:00.000Z';
const desk = '/community/my-stories';
const base = `/community-reporter/submissions/${id}`;
const record = {
  id, sourceType: 'community', headline: 'Synthetic submission', reviewStatus: 'APPROVED',
  publicationStatus: 'draft', isPublished: false, published: false, publicUrl: null, linkedArticleId: editionId,
  affectsLiveSite: false, isDeleted: false, canSoftDelete: true, canRestore: false, canPermanentDelete: false, createdAt: at,
};
const live = { ...record, headline: 'Verified fixture', publicationStatus: 'published', isPublished: true, published: true, publicUrl: url };
const deleted = { ...record, headline: 'Removed fixture', reviewStatus: 'DELETED', isDeleted: true, canSoftDelete: false, canRestore: true, canPermanentDelete: true };
const retained = { ...record, headline: 'Retained fixture', reviewStatus: 'REJECTED', status: 'REJECTED' };
const permissions = (isDeleted: boolean) => ({ id, isDeleted, canSoftDelete: !isDeleted, canRestore: isDeleted, canPermanentDelete: isDeleted });
const receipt = (action: 'soft_delete' | 'restore' | 'permanent_delete') => ({
  ok: true, success: true, id, action, affectsLiveSite: false, isDeleted: action !== 'restore',
  row: action === 'permanent_delete' ? null : permissions(action !== 'restore'),
  ...(action === 'restore' ? { restoredAt: at, status: 'REJECTED' } : action === 'soft_delete' ? { deletedAt: at } : {}),
});
const envelope = (items: unknown[], total = items.length, page = 1, limit = 25) => ({
  ok: true, items, total, page, limit, pages: Math.max(1, Math.ceil(total / limit)),
});
function mount(component: ReactElement, entry = '/') {
  return render(<MemoryRouter initialEntries={[entry]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>{component}</MemoryRouter>);
}
async function openActions(title: string) {
  const row = (await screen.findByText(title)).closest('tr')!;
  fireEvent.click(within(row).getByText('Actions'));
  return within(row);
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('VITE_COMMUNITY_REPORTER_CONTRACT', 'phase5ab');
  stub.role = 'admin';
  stub.cms = { canManageNews: false, canReadOwnDrafts: false };
});
afterEach(() => { cleanup(); vi.unstubAllEnvs(); });

describe('Story Desk contracts', () => {
  it('has no requests in compatibility mode, including direct client calls', async () => {
    stub.get.mockResolvedValueOnce({ data: envelope([record]) });
    const row = (await fetchCommunityStories()).items[0];
    stub.get.mockClear();
    vi.stubEnv('VITE_COMMUNITY_REPORTER_CONTRACT', 'phase5a');
    for (const read of [() => fetchCommunityStories(), () => fetchCommunityStats(),
      () => listReporterStoriesForAdmin(contactId), () => performDeskAction('trash', row, 'founder')]) {
      await expect(read()).rejects.toThrow();
    }
    expect(stub.get).not.toHaveBeenCalled(); expect(stub.post).not.toHaveBeenCalled(); expect(stub.del).not.toHaveBeenCalled();
  });

  it('preserves distinct filtered server totals and keeps ambiguous links out of the reader and editor', async () => {
    stub.get.mockResolvedValueOnce({ data: envelope([live], 73, 2, 25) });
    const published = await fetchCommunityStories({ publicationStatus: 'published', status: 'approved', page: 2 });
    expect(stub.get).toHaveBeenCalledWith(desk, expect.objectContaining({ params: { publicationStatus: 'published', status: 'approved', page: 2, limit: 25 } }));
    expect(published).toMatchObject({ total: 73, pages: 3, items: [{ reviewStatus: 'APPROVED', publicUrl: url }] });
    const ambiguous = { ...record, publicationStatus: 'unverified', status: 'PUBLISHED', articleSlug: 'legacy', linkedArticleStatus: 'published' };
    stub.get.mockResolvedValueOnce({ data: envelope([ambiguous]) });
    expect((await fetchCommunityStories({ publicationStatus: 'not_published' })).items[0]).toMatchObject({
      publicationStatus: 'unverified', publicUrl: null, linkedArticleId: null,
    });
  });

  it('rejects old envelopes, contradictory live evidence and ignored filters; valid zero differs from missing', async () => {
    const cases: [unknown, CommunityStoriesQuery][] = [
      [{ stories: [], total: 0 }, {}], [envelope([{ ...live, reviewStatus: undefined }]), {}],
      [envelope([{ ...record, publicUrl: url }]), {}], [envelope([{ ...live, publicUrl: '//foreign.invalid/story' }]), {}],
      [envelope([{ ...live, isPublished: 'true' }]), {}], [envelope([record]), { publicationStatus: 'published' }],
      [envelope([retained]), { status: 'deleted' }], [envelope([{ ...deleted, reviewStatus: 'REJECTED' }]), { status: 'deleted' }],
      [{ ...envelope([]), total: '0' }, {}], [{ ...envelope([]), page: 2 }, {}],
    ];
    for (const [data, query] of cases) {
      stub.get.mockResolvedValueOnce({ data });
      await expect(fetchCommunityStories(query)).rejects.toThrow();
    }
    stub.get.mockResolvedValueOnce({ data: envelope([]) });
    expect(await fetchCommunityStories()).toMatchObject({ total: 0, items: [] });
    expect(stub.get.mock.calls.map(([path]) => path)).toEqual(Array(cases.length + 1).fill(desk));
  });

  it('uses canonical numeric aggregates only, not shape aliases or directory/approval proxies', async () => {
    stub.get.mockResolvedValueOnce({ data: { pendingStories: 0, totalReporters: 70, verifiedJournalists: 6 } });
    expect(await fetchCommunityStats()).toEqual({ pendingByStoredStatus: 0, directoryContacts: 70, directoryContactsMarkedVerified: 6 });
    stub.get.mockResolvedValueOnce({ data: { pendingCount: 9, total: 99, approvedCount: 10, totalReporters: '8', verifiedJournalists: -1 } });
    expect(await fetchCommunityStats()).toEqual({ pendingByStoredStatus: null, directoryContacts: null, directoryContactsMarkedVerified: null });
    expect(stub.get.mock.calls.map(([path]) => path)).toEqual(['/community/stats', '/community/stats']);
  });

  it('keeps rejection active; management role and explicit row capabilities are both necessary', async () => {
    stub.get.mockResolvedValueOnce({ data: envelope([retained]) });
    const row = (await fetchCommunityStories({ status: 'rejected' })).items[0];
    await expect(performDeskAction('permanent', row, 'founder')).rejects.toThrow();
    await expect(performDeskAction('restore', row, 'admin')).rejects.toThrow();
    for (const role of ['editor', 'founder-assistant', undefined]) {
      await expect(performDeskAction('trash', row, role)).rejects.toThrow();
    }
    for (const override of [{ canSoftDelete: undefined }, { canRestore: true }, { sourceType: 'youth_pulse' }, { affectsLiveSite: undefined }]) {
      stub.get.mockResolvedValueOnce({ data: envelope([{ ...record, ...override }]) });
      const suppressed = (await fetchCommunityStories()).items[0];
      await expect(performDeskAction('trash', suppressed, 'founder')).rejects.toThrow();
    }
    expect(stub.post).not.toHaveBeenCalled(); expect(stub.del).not.toHaveBeenCalled();
  });

  it('honors denials, conflicts and uncertain write receipts without invoking a second route', async () => {
    stub.get.mockResolvedValueOnce({ data: envelope([record]) });
    const row = (await fetchCommunityStories()).items[0];
    const failures = [401, 403, 404, 409, 503].map(status => ({ response: { status } }));
    for (const failure of failures) {
      stub.post.mockRejectedValueOnce(failure);
      await expect(performDeskAction('trash', row, 'admin')).rejects.toBe(failure);
    }
    const malformed = [null, {}, { ok: true }, receipt('permanent_delete'), { ...receipt('soft_delete'), id: editionId },
      { ...receipt('soft_delete'), affectsLiveSite: true }, { ...receipt('soft_delete'), row: null }];
    for (const data of malformed) {
      stub.post.mockResolvedValueOnce({ data });
      await expect(performDeskAction('trash', row, 'admin')).rejects.toThrow();
    }
    stub.post.mockResolvedValueOnce({ data: { ...receipt('soft_delete'), deletedAt: undefined, alreadyDeleted: true } });
    await expect(performDeskAction('trash', row, 'admin')).resolves.toBeUndefined();
    expect(stub.post.mock.calls).toEqual(Array(failures.length + malformed.length + 1).fill([`${base}/trash`]));
    expect(stub.del).not.toHaveBeenCalled();
  });

  it('uses inclusive browser-local dates rather than slicing UTC midnights', () => {
    const now = new Date(2026, 10, 24, 1);
    const range = presetRange('Today', now);
    expect(range).toEqual({ dateFrom: '2026-11-24', dateTo: '2026-11-24' });
    const q = deskQuery({ ...initialFilters, ...range }, false, 1);
    expect(q.dateFrom).toBe(new Date(2026, 10, 24, 0).toISOString());
    expect(q.dateTo).toBe(new Date(2026, 10, 24, 23, 59, 59, 999).toISOString());
  });
});

describe('Mounted Story Desk, history and existing metrics screens', () => {
  it.each(['founder', 'editor'])('suppresses private drafts, links and totals in the Desk and standalone history for %s', async role => {
    stub.role = role;
    const unsent = { ...record, status: ' dRaFt ', headline: 'Unsent working headline', reporterEmail: 'private@example.invalid', reviewStatus: 'APPROVED' };
    stub.get.mockResolvedValueOnce({ data: envelope([unsent], 945) });
    mount(<MyCommunityStories />); await screen.findByRole('alert');
    expect(screen.getByText('Matching submission records (server total)').nextElementSibling).toHaveTextContent('Unavailable');
    expect(screen.queryByText('Actions')).toBeNull();
    for (const value of [unsent.headline, unsent.reporterEmail, id, editionId, '945']) expect(document.body.innerHTML).not.toContain(value);
    cleanup();
    stub.get.mockResolvedValueOnce({ data: { success: true, items: [{ ...unsent, status: 'DELETED', previousStatus: 'Draft' }], total: 945, page: 1, limit: 25 } });
    mount(<ReporterStoriesAdmin />, `/community/reporter-stories?reporterKey=${contactId}`); await screen.findByRole('alert');
    for (const value of [unsent.headline, unsent.reporterEmail, id, '945']) expect(document.body.innerHTML).not.toContain(value);
    expect(stub.get.mock.calls.map(([path]) => path)).toEqual([desk, `/community-reporter/contacts/${contactId}/stories`]);
    expect(stub.post).not.toHaveBeenCalled(); expect(stub.del).not.toHaveBeenCalled();
  });

  it('labels current received records and withholds an inconsistent preview total rather than subtracting a page', async () => {
    stub.get.mockImplementation(async (path, { params: p }) => {
      if (path === '/community/stats') return { data: { totalReporters: 4, verifiedJournalists: 0 } };
      return { data: p.status === 'pending' ? envelope([], 0, 1, 5)
        : envelope([{ ...record, headline: 'Not for editorial use', reviewStatus: 'DRAFT' }], 61, 1, 5) };
    });
    mount(<ReporterPortal />);
    expect(await screen.findByText('Submitted stories under review — server total')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Story cohort'), { target: { value: 'current' } });
    await screen.findByRole('alert');
    expect(screen.getByText('Received submissions (currently not deleted) — server total').nextElementSibling).toHaveTextContent('Unavailable');
    expect(screen.getByText('Records in this preview').nextElementSibling).toHaveTextContent('Unavailable');
    expect(screen.getByText('Directory contact records (all)').nextElementSibling).toHaveTextContent('4');
    expect(screen.getByText('Registered reporter accounts').nextElementSibling).toHaveTextContent('Unavailable');
    for (const value of [id, 'Not for editorial use', '61', '60']) expect(screen.queryByText(value)).toBeNull();
    expect(document.body.innerHTML).not.toContain(`/admin/community-reporter/${id}`);
    expect(stub.get.mock.calls.map(([path]) => path)).toEqual(['/community/stats', desk, desk]);
  });

  it('preserves a released revision and CMS draft but refuses private lifecycle inputs and restore receipts', async () => {
    stub.get.mockResolvedValueOnce({ data: envelope([{ ...record, reviewStatus: 'NEEDS_REVISION', previousStatus: 'DRAFT', portalDraftPrivate: false }]) });
    const row = (await fetchCommunityStories({ status: 'pending' })).items[0];
    expect(row).toMatchObject({ id, reviewStatus: 'NEEDS_REVISION', linkedArticleId: editionId, publicUrl: null });
    await expect(performDeskAction('trash', { ...row, reviewStatus: 'DRAFT' }, 'founder')).rejects.toThrow();
    expect(stub.post).not.toHaveBeenCalled();
    stub.get.mockResolvedValueOnce({ data: envelope([deleted]) });
    const inTrash = (await fetchCommunityStories({ status: 'deleted' })).items[0];
    stub.post.mockResolvedValueOnce({ data: { ...receipt('restore'), status: ' DRAFT ' } });
    await expect(performDeskAction('restore', inTrash, 'founder')).rejects.toThrow();
    expect(stub.post.mock.calls).toEqual([[`${base}/restore`]]);
  });

  it.each([
    [false, false, null],
    [false, true, `/draft-desk/${editionId}`],
    [true, false, `/admin/articles/${editionId}/edit`],
    [true, true, `/admin/articles/${editionId}/edit`],
  ] as const)('routes a verified link for Manage=%s, own drafts=%s; never opens an ambiguous CMS ID', async (manage, own, expected) => {
    stub.cms = { canManageNews: manage, canReadOwnDrafts: own };
    const unknown = { ...record, id: contactId, headline: 'Ambiguous source', publicationStatus: 'unverified' };
    stub.get.mockResolvedValueOnce({ data: envelope([record, unknown]) });
    mount(<MyCommunityStories />);
    const actions = await openActions(record.headline);
    const link = actions.queryByRole('link', { name: 'Open linked CMS article' });
    if (expected) expect(link).toHaveAttribute('href', expected);
    else expect(link).toBeNull();
    expect(!!screen.queryByRole('link', { name: 'Manage News Articles' })).toBe(manage);
    expect((await openActions(unknown.headline)).queryByRole('link', { name: 'Open linked CMS article' })).toBeNull();
    expect(stub.get.mock.calls.map(([path]) => path)).toEqual([desk]);
  });

  it('rejects an inexact Portal role before reads and suppresses all four screens when the interlock is off', () => {
    stub.role = 'assistant-admin';
    mount(<ReporterPortal />); expect(screen.getByRole('alert')).toHaveTextContent('Founder/Admin'); cleanup();
    vi.stubEnv('VITE_COMMUNITY_REPORTER_CONTRACT', ''); stub.role = 'founder';
    mount(<ReporterPortal />); cleanup(); mount(<MyCommunityStories />); cleanup();
    mount(<ReporterStoriesAdmin />, `/community/reporter-stories?reporterKey=${contactId}`); cleanup(); mount(<CommunityHome />);
    expect(stub.get).not.toHaveBeenCalled();
  });

  it('loads rejected and Deleted separately, confirms trash, and restores the previous review state', async () => {
    let removed = false;
    stub.get.mockImplementation(async (_path, { params: p }) =>
      ({ data: envelope(p.status === 'deleted' ? (removed ? [deleted] : []) : (removed ? [] : [retained])) }));
    stub.post.mockImplementation(async path => {
      if (path === `${base}/trash`) { removed = true; return { data: receipt('soft_delete') }; }
      if (path === `${base}/restore`) { removed = false; return { data: receipt('restore') }; }
      throw new Error('Unexpected mutation');
    });
    mount(<MyCommunityStories />);
    await screen.findByText(retained.headline);
    fireEvent.change(screen.getByLabelText('Review status'), { target: { value: 'rejected' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }));
    let actions = await openActions(retained.headline);
    expect(actions.queryByRole('button', { name: /permanently/i })).toBeNull();
    fireEvent.click(actions.getByRole('button', { name: 'Move to Deleted' }));
    expect(stub.post).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Move to Deleted' }));
    await screen.findByText('Record moved to Deleted.');
    fireEvent.click(screen.getByRole('button', { name: 'Deleted' }));
    actions = await openActions(deleted.headline);
    fireEvent.click(actions.getByRole('button', { name: 'Restore' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Restore' }));
    await screen.findByText('Record restored.');
    fireEvent.click(screen.getByRole('button', { name: 'Table' }));
    await screen.findByText(retained.headline);
    expect(stub.post.mock.calls).toEqual([[`${base}/trash`], [`${base}/restore`]]);
    expect(stub.del).not.toHaveBeenCalled();
    expect(stub.get.mock.calls.map(([, c]) => c.params.status)).toContain('deleted');
  });

  it.each([true, false])('requires typed individual permanent confirmation; valid receipt: %s', async valid => {
    let exists = true;
    stub.get.mockImplementation(async (_path, { params: p }) => ({ data: envelope(p.status === 'deleted' && exists ? [deleted] : []) }));
    stub.del.mockImplementation(async () => {
      exists = false; return { data: valid ? receipt('permanent_delete') : { ok: true } };
    });
    mount(<MyCommunityStories />);
    fireEvent.click(screen.getByRole('button', { name: 'Deleted' }));
    const actions = await openActions(deleted.headline);
    fireEvent.click(actions.getByRole('button', { name: 'Delete permanently' }));
    const dialog = within(screen.getByRole('dialog'));
    const confirm = dialog.getByRole('button', { name: 'Delete permanently' });
    expect(confirm).toBeDisabled();
    fireEvent.change(dialog.getByLabelText(/Type DELETE/), { target: { value: 'DELETE' } });
    fireEvent.click(confirm);
    if (valid) await screen.findByText('Record permanently deleted.');
    else {
      await screen.findByText(/Actions paused/);
      expect(stub.ok).not.toHaveBeenCalled();
      expect(screen.queryByText(deleted.headline)).toBeNull();
    }
    expect(stub.del.mock.calls).toEqual([[`${base}/permanent`]]); expect(stub.post).not.toHaveBeenCalled();
  });

  it('uses server publication filtering before pagination; a stale older page cannot replace it', async () => {
    let finishOlder!: () => void;
    stub.get.mockImplementation(async (_p, { params: p }) => {
      if (p.publicationStatus !== 'published') await new Promise<void>(resolve => { finishOlder = resolve; });
      const row = p.publicationStatus === 'published' ? { ...live, headline: `Public fixture page ${p.page}` } : record;
      return { data: envelope([row], 71, p.page) };
    });
    mount(<MyCommunityStories />);
    fireEvent.change(screen.getByLabelText('Publication status'), { target: { value: 'published' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }));
    const first = await openActions('Public fixture page 1');
    expect(first.getByRole('link', { name: 'Open verified reader API' })).toHaveAttribute('href', url.replace('/api/', '/admin-api/'));
    expect(screen.getByText('71')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByText('Public fixture page 2');
    await act(async () => finishOlder());
    expect(screen.queryByText(record.headline)).toBeNull();
    expect(screen.getByText('Page 2 of 3')).toBeInTheDocument();
    expect(stub.get.mock.calls.at(-1)?.[1].params).toEqual({ publicationStatus: 'published', page: 2, limit: 25 });
  });

  it('keeps reporter history contact-ID scoped and read-only, even for a Founder', async () => {
    stub.role = 'founder';
    mount(<ReporterStoriesAdmin />, '/community/reporter-stories?reporterKey=fixture%40example.invalid');
    expect(stub.get).not.toHaveBeenCalled();
    stub.get.mockResolvedValueOnce({ data: { success: true, items: [{ ...record, status: 'PUBLISHED' }], total: 31, page: 1, limit: 25 } });
    fireEvent.change(screen.getByLabelText('Directory contact ID'), { target: { value: contactId } });
    fireEvent.click(screen.getByRole('button', { name: 'Load' }));
    await screen.findByText(record.headline);
    expect(screen.getByText('31')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: /delete|trash|restore/i })).toBeNull();
    expect(screen.queryByRole('link', { name: /verified reader/i })).toBeNull();
    expect(stub.get.mock.calls.map(([path]) => path)).toEqual([`/community-reporter/contacts/${contactId}/stories`]);
    stub.get.mockRejectedValueOnce({ response: { status: 403 } });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/denied/i);
    expect(screen.queryByText(record.headline)).toBeNull();
    expect(stub.get.mock.calls).toHaveLength(2);
  });

  it('uses the Hub count endpoint alone and never renders a missing metric as zero', async () => {
    stub.get.mockResolvedValueOnce({ data: { pendingStories: 0, totalReporters: 42, approvedCount: 304 } });
    mount(<CommunityHome />);
    await screen.findByText('42');
    expect(screen.getByText('0')).toBeInTheDocument();
    expect(screen.getByText('Contacts marked verified (all types)').nextElementSibling).toHaveTextContent('Unavailable');
    expect(stub.get.mock.calls.map(([path]) => path)).toEqual(['/community/stats']);
  });

  it('conceals both Portal panels if an endpoint denies access, even if its sibling read succeeded', async () => {
    stub.get.mockImplementation(async (path: string) => {
      if (path === '/community/stats') throw { response: { status: 403 } };
      return { data: envelope([{ ...record, reviewStatus: 'UNDER_REVIEW' }], 15, 1, 5) };
    });
    mount(<ReporterPortal />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/denied/i);
    expect(screen.queryByText(record.headline)).toBeNull();
    expect(screen.queryByText('15')).toBeNull();
    expect(screen.queryByLabelText('Story cohort')).toBeNull();
  });

  it('separates Portal account unknowns, verified contact flags, and totals for the selected preview', async () => {
    stub.get.mockImplementation(async (path, { params: p }) => {
      if (path === '/community/stats') return { data: { totalReporters: 43, verifiedJournalists: 7, registeredAccounts: 900, suspendedCount: 10 } };
      if (path === desk) return { data: p.status === 'pending'
        ? envelope([{ ...record, reviewStatus: 'UNDER_REVIEW' }], 68, 1, 5) : envelope([live], 12, 1, 5) };
      throw new Error('Unexpected route');
    });
    mount(<ReporterPortal />);
    await screen.findByText('68');
    expect(screen.getByText('Records in this preview').nextElementSibling).toHaveTextContent('1');
    for (const name of ['Registered reporter accounts', 'Suspended reporter accounts', 'Submissions received (lifetime, excluding private drafts)']) {
      expect(screen.getByText(name).nextElementSibling).toHaveTextContent('Unavailable');
    }
    fireEvent.change(screen.getByLabelText('Story cohort'), { target: { value: 'published' } });
    await screen.findByText('12');
    expect(screen.getByText(live.headline)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: live.headline })).toHaveAttribute('href', `/admin/community-reporter/${id}`);
    expect(screen.queryByRole('link', { name: 'Open linked CMS article' })).toBeNull();
    expect(screen.queryByText('68')).toBeNull();
    expect(stub.get.mock.calls.map(([path]) => path)).toEqual(['/community/stats', desk, desk]);
    stub.get.mockRejectedValueOnce({ response: { status: 409 } });
    fireEvent.change(screen.getByLabelText('Story cohort'), { target: { value: 'draft' } });
    expect(await screen.findByRole('alert')).toHaveTextContent(/conflict/i);
    expect(screen.queryByText(live.headline)).toBeNull();
    expect(screen.getByText('Linked CMS drafts — server total').nextElementSibling).toHaveTextContent('Unavailable');
  });
});
