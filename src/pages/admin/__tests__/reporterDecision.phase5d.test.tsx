import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CommunityReporterDetailPage from '../CommunityReporterDetailPage';
import Queue from '../CommunityReporterPage';
import YouthDirectory from '@/pages/community/YouthPulseContributorDirectory';
import { appendPrivateProfileNote, decideSubmission, releaseReporterFeedback } from '@/api/adminCommunityReporterApi';
import type { CommunitySubmission } from '@/types/CommunitySubmission';
import { useVerifiedReporterFixture } from '@/tests/verifiedReporterBackend';

useVerifiedReporterFixture();

const m = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), ok: vi.fn(), role: 'founder' }));
vi.mock('@/lib/adminApi', () => ({ adminApi: m }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { role: m.role } }) }));
vi.mock('@/components/ui/toast-bridge', () => ({ useNotify: () => ({ ok: m.ok }) }));
vi.mock('@/hooks/useEditorialAccess', () => ({ useEditorialAccess: () => ({ canManageNews: true }) }));

const id = '000000000000000000000001';
const articleId = '000000000000000000000002';
const story = (status: string) => ({ id, _id: id, headline: 'Fixture headline', story: 'Submitted body', body: 'Submitted body', sourceType: 'community_reporter', status,
  internalComment: 'Private desk note', rejectReason: 'Private desk reason', contactEmail: 'fixture@example.invalid' });
function showDetail() {
  render(<MemoryRouter initialEntries={[`/admin/community-reporter/${id}`]}><Routes>
    <Route path="/admin/community-reporter/:id" element={<CommunityReporterDetailPage />} />
    <Route path={`/admin/articles/${articleId}/edit`} element={<div>Correct editorial workspace</div>} />
  </Routes></MemoryRouter>);
}
beforeEach(() => { vi.resetAllMocks(); vi.stubEnv('VITE_COMMUNITY_REPORTER_CONTRACT', 'phase5ab'); m.role = 'founder'; });
afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('Community decision contract', () => {
  it.each(['founder', 'editor'])('withholds even direct detail and every story action from %s on draft evidence', async role => {
    m.role = role;
    const privateRow = { ...story('SUBMITTED'), previousStatus: '  dRaFt ', reporterProfileId: articleId } as CommunitySubmission;
    m.get.mockResolvedValue({ status: 200, data: { success: true, submission: privateRow } });
    showDetail();
    await screen.findByText(/could not be confirmed/i);
    for (const value of [id, privateRow.headline, privateRow.body, privateRow.contactEmail, privateRow.internalComment]) {
      expect(document.body.innerHTML).not.toContain(value);
    }
    expect(screen.queryByRole('button', { name: /approve|reject|note|feedback|contact|CMS/i })).toBeNull();
    for (const decision of ['approve', 'reject'] as const) await expect(decideSubmission(privateRow, decision)).rejects.toThrow();
    await expect(appendPrivateProfileNote(privateRow, 'Internal only')).rejects.toThrow();
    await expect(releaseReporterFeedback('founder', { ...privateRow, status: 'approved' }, 'New note')).rejects.toThrow();
    expect(m.get.mock.calls).toEqual([[`/community-reporter/submissions/${id}`]]);
    expect(m.post).not.toHaveBeenCalled(); expect(m.patch).not.toHaveBeenCalled(); expect(m.put).not.toHaveBeenCalled();
  });

  it('does not expose an owner draft through Youth or show a successful decision for a contradictory receipt', async () => {
    const draft = { ...story('approved'), portalDraftPrivate: true, linkedArticleId: articleId };
    m.get.mockResolvedValueOnce({ status: 200, data: { success: true, submissions: [{ ...draft, sourceType: 'youth_pulse' }] } });
    render(<MemoryRouter><YouthDirectory /></MemoryRouter>);
    await screen.findByText(/could not be confirmed/i);
    expect(document.body.innerHTML).not.toContain(draft.contactEmail);
    expect(m.get).toHaveBeenCalledTimes(1);
    cleanup();
    m.get.mockResolvedValueOnce({ status: 200, data: { success: true, submission: story('SUBMITTED') } });
    m.post.mockResolvedValueOnce({ status: 200, data: { ok: true, success: true, created: false, articleId, submission: draft } });
    showDetail(); fireEvent.click(await screen.findByRole('button', { name: 'Approve and link CMS draft' }));
    await screen.findByText(/could not be confirmed/i);
    expect(screen.queryByText(draft.headline)).toBeNull();
    expect(screen.queryByText('Open linked CMS article')).toBeNull(); expect(m.ok).not.toHaveBeenCalled();
    expect(m.get).toHaveBeenCalledTimes(2); expect(m.post).toHaveBeenCalledTimes(1); expect(m.put).not.toHaveBeenCalled();
  });

  it('does not seek an owner or compatibility route after a private/missing detail returns 404', async () => {
    m.get.mockRejectedValue({ response: { status: 404, data: { message: 'Raw detail should not be rendered' } } });
    showDetail(); await screen.findByText(/record or operation unavailable/i);
    expect(screen.queryByText(/raw detail/i)).toBeNull();
    expect(m.get.mock.calls).toEqual([[`/community-reporter/submissions/${id}`]]);
    expect(m.post).not.toHaveBeenCalled();
  });

  it('does not present Youth intake labels as public evidence or expose unselected contact details', async () => {
    m.get.mockResolvedValue({ status: 200, data: { success: true, submissions: [{
      ...story('published'), sourceType: 'youth_pulse', desk: 'youth_pulse', reporterName: 'Synthetic student',
    }] } });
    render(<MemoryRouter><YouthDirectory /></MemoryRouter>);
    const selected = await screen.findByRole('button', { name: 'Synthetic student' });
    expect(screen.queryByText('fixture@example.invalid')).not.toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'Unavailable' })).toBeInTheDocument();
    fireEvent.click(selected);
    expect(screen.getByText('fixture@example.invalid')).toBeInTheDocument();
    expect(screen.getByText(/verified public count unavailable/)).toBeInTheDocument();
    expect(m.post).not.toHaveBeenCalled();
  });
  it('makes no private read or approval/feedback write with a legacy Backend', async () => {
    vi.stubEnv('VITE_COMMUNITY_REPORTER_CONTRACT', '');
    showDetail();
    await screen.findByText(/corrected Backend is verified/i);
    await expect(decideSubmission(story('SUBMITTED') as CommunitySubmission, 'approve')).rejects.toThrow();
    await expect(releaseReporterFeedback('founder', story('APPROVED') as CommunitySubmission, 'Hello')).rejects.toThrow();
    expect(m.get).not.toHaveBeenCalled(); expect(m.post).not.toHaveBeenCalled(); expect(m.patch).not.toHaveBeenCalled();
  });

  it('creates one source through the decision only, then opens the confirmed CMS ID', async () => {
    m.get.mockResolvedValue({ status: 200, data: { success: true, submission: story('SUBMITTED') } });
    m.post.mockResolvedValue({ status: 200, data: { ok: true, success: true, created: true, articleId, submission: { ...story('APPROVED'), linkedArticleId: articleId } } });
    showDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'Approve and link CMS draft' }));
    await screen.findByRole('button', { name: 'Open linked CMS article' });
    expect(m.post.mock.calls).toEqual([[`/community-reporter/submissions/${id}/decision`, { decision: 'approve' }]]);
    expect(m.ok).toHaveBeenCalledWith('CMS draft created. Nothing was published.');
    fireEvent.click(screen.getByRole('button', { name: 'Open linked CMS article' }));
    expect(await screen.findByText('Correct editorial workspace')).toBeInTheDocument();
    expect(m.put).not.toHaveBeenCalled();
  });

  it('reuses EN/HI/GU source after Save Update and publication without an article mutation', async () => {
    const published = { articleId, status: 'published', title: 'Edited by a human', publishedAt: '2026-01-03T00:00:00Z',
      editions: ['en','hi','gu'].map(lang => ({ lang, url: `/read/fixture-${lang}`, id: `${lang}-original` })) };
    const before = JSON.stringify(published);
    m.post.mockImplementation(async (url, payload) => {
      expect(url).toBe(`/community-reporter/submissions/${id}/decision`);
      expect(payload).toEqual({ decision: 'approve' });
      return { status: 200, data: { ok: true, success: true, articleId, created: false, submission: { ...story('PUBLISHED'), linkedArticleId: articleId } } };
    });
    for (let i = 0; i < 2; i++) expect(await decideSubmission(story('PUBLISHED') as CommunitySubmission, 'approve')).toMatchObject({ articleId, created: false });
    expect(m.put).not.toHaveBeenCalled(); expect(m.patch).not.toHaveBeenCalled(); expect(JSON.stringify(published)).toBe(before);
  });

  it.each([403,409,503,'wrong article','ambiguous story','no receipt'])('refuses unconfirmed approval %s and blocks another dispatch until refresh', async failure => {
    m.get.mockResolvedValue({ status: 200, data: { success: true, submission: story('PENDING_FOUNDER') } });
    if (typeof failure === 'number') m.post.mockRejectedValue({ response: { status: failure } });
    else m.post.mockResolvedValue({ status: 200, data: { ok: true, success: true, created: failure === 'no receipt' ? undefined : false, articleId,
      submission: { ...story('APPROVED'), id: failure === 'ambiguous story' ? articleId : id, linkedArticleId: failure === 'wrong article' ? id : articleId } } });
    showDetail(); fireEvent.click(await screen.findByRole('button', { name: 'Approve and link CMS draft' }));
    await screen.findByText(/permission denied|conflict: stop|could not be confirmed/i);
    expect(screen.queryByText('Open linked CMS article')).not.toBeInTheDocument();
    const retry = screen.queryByRole('button', { name: 'Approve and link CMS draft' });
    if (retry) expect(retry).toBeDisabled();
    expect(m.ok).not.toHaveBeenCalled(); expect(m.post).toHaveBeenCalledTimes(1); expect(m.put).not.toHaveBeenCalled();
  });

  it('keeps editorial material private and gives only the Founder a separate release action', async () => {
    m.get.mockResolvedValue({ status: 200, data: { success: true, submission: story('REJECTED') } });
    m.patch.mockResolvedValue({ status: 200, data: { ok: true } });
    m.role = 'editor'; showDetail(); await screen.findByText(/Internal note: Private desk note/);
    expect(screen.queryByText('Release feedback')).not.toBeInTheDocument();
    expect(screen.queryByText('fixture@example.invalid')).not.toBeInTheDocument();
    await expect(releaseReporterFeedback('editor', story('REJECTED') as CommunitySubmission, 'Text')).rejects.toThrow();
    cleanup(); m.role = 'founder'; vi.spyOn(window, 'confirm').mockReturnValue(true);
    showDetail(); const input = await screen.findByLabelText(/New text for the reporter/);
    expect(input).toHaveValue(''); expect(screen.getByText('No feedback released.')).toBeInTheDocument();
    fireEvent.change(input, { target: { value: '  Please check the date. ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Release feedback' }));
    await screen.findByText('Please check the date.');
    expect(m.patch.mock.calls).toEqual([[`/community-reporter/submissions/${id}/reporter-feedback`, { reporterFeedback: 'Please check the date.' }]]);
    fireEvent.click(screen.getByRole('button', { name: 'Clear released feedback' }));
    await screen.findByText('No feedback released.');
    expect(m.patch.mock.lastCall?.[1]).toEqual({ reporterFeedback: null }); expect(m.post).not.toHaveBeenCalled();
  });

  it('rejects privately without trash, feedback release or CMS writes', async () => {
    m.get.mockResolvedValue({ status: 200, data: { success: true, submission: story('SUBMITTED') } });
    m.post.mockResolvedValue({ status: 200, data: { ok: true, success: true, submission: story('REJECTED') } });
    showDetail();
    fireEvent.change(await screen.findByLabelText(/Internal rejection reason \(optional/), { target: { value: 'Internal review only' } });
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    await screen.findByText('No feedback released.');
    expect(m.post.mock.calls).toEqual([[`/community-reporter/submissions/${id}/decision`, { decision: 'reject', rejectReason: 'Internal review only' }]]);
    expect(m.patch).not.toHaveBeenCalled(); expect(m.put).not.toHaveBeenCalled();
  });

  it('allows a queue reviewer to append a private note to the linked profile only', async () => {
    m.role = 'editor';
    m.get.mockResolvedValue({ status: 200, data: { success: true, submission: { ...story('REJECTED'), reporterProfileId: articleId } } });
    m.post.mockResolvedValue({ status: 200, data: { ok: true } });
    showDetail();
    fireEvent.change(await screen.findByLabelText('Private note for the linked staff profile'), { target: { value: ' Staff follow-up ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add private profile note' }));
    await waitFor(() => expect(m.ok).toHaveBeenCalled());
    expect(m.post.mock.calls).toEqual([[`/community-reporter/network/profiles/${articleId}/notes`, { message: 'Staff follow-up' }]]);
    expect(m.patch).not.toHaveBeenCalled(); expect(screen.queryByText('Release feedback')).not.toBeInTheDocument();
  });

  it('reviews only classified submissions and does not fetch a contact directory or update Youth articles', async () => {
    const rows = [story('SUBMITTED'), { ...story('new'), id: articleId, _id: articleId, sourceType: 'youth_pulse', headline: 'Youth fixture' }];
    const unsent = { ...story('DRAFT'), id: '000000000000000000000003', headline: 'Private unsent draft' };
    m.get.mockImplementation(async (url, { params }) => {
      expect(url).toBe('/community-reporter/queue');
      const items = m.get.mock.calls.length === 1 ? [...rows, unsent] : rows;
      return { status: 200, data: { ok: true, items, meta: { statusFilter: params.status, page: 1, limit: 20, total: items.length } } };
    });
    m.post.mockRejectedValue({ response: { status: 409 } });
    render(<MemoryRouter><Queue /></MemoryRouter>);
    await screen.findByRole('alert');
    expect(screen.queryByText('Private unsent draft')).not.toBeInTheDocument();
    expect(screen.queryByText('Youth fixture')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    expect(m.get).toHaveBeenCalledTimes(1); expect(m.post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh queue' }));
    await screen.findByText('Youth fixture');
    expect(screen.queryByText('Private unsent draft')).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Approve' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/conflict/i));
    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled();
    expect(m.get).toHaveBeenCalledTimes(2); expect(m.put).not.toHaveBeenCalled();
  });
});
