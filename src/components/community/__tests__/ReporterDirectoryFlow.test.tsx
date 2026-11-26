import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { type ReactNode } from 'react';
import ReporterProfileDrawer from '../ReporterProfileDrawer';
import ReporterStoriesDrawer from '../ReporterStoriesDrawer';
import JournalistApplications from '@/pages/community/JournalistApplications';
import ReporterContactDirectory from '@/pages/community/ReporterContactDirectory';
import { useVerifiedReporterFixture } from '@/tests/verifiedReporterBackend';

useVerifiedReporterFixture();

const { api, auth } = vi.hoisted(() => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn() },
  auth: { user: { id: 'staff-id', role: 'admin' }, isReady: true, isSessionResolved: true, isRestoring: false, isLoading: false, isAuthenticated: true },
}));
vi.mock('@/api/adminApi', () => ({ default: api }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => auth }));
const id = 'a'.repeat(24), target = 'b'.repeat(24), email = 'synthetic@example.test';
const noop = () => {};
const profile = (contactId = id, status = 'suspended', version = 1) => ({
  success: true, item: { id: contactId, contactId, directoryStatus: 'active', rawStatus: status, name: contactId === id ? 'Contact A' : 'Contact B',
    email, verification: 'revoked', reporterType: 'journalist', approvedStories: 2, publishedStories: 0 },
  profile: { id: contactId, email, reporterKey: email, contact: { email, notes: 'Internal synthetic note' },
    portal: { lastLoginAt: null, authVersion: version, pendingEmail: null, pendingEmailRequestedAt: null } },
});
function show(component: ReactNode, path = '/') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }} initialEntries={[path]}><QueryClientProvider client={client}>{component}</QueryClientProvider></MemoryRouter>);
}
function drawer() { return <ReporterProfileDrawer open contactId={id} onClose={noop} />; }
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
beforeEach(() => {
  vi.resetAllMocks(); auth.user.role = 'admin'; vi.stubEnv('VITE_COMMUNITY_REPORTER_CONTRACT', 'phase5ab');
});
afterEach(() => { cleanup(); vi.unstubAllEnvs(); });

describe('private directory and moderation controls', () => {
  it.each(['founder', 'admin'])('withholds the entire directory story page and count for %s if a private marker is returned', async role => {
    auth.user.role = role;
    api.get.mockResolvedValue({ data: { success: true, total: 97, page: 1, limit: 25, items: [
      { id, headline: 'Released directory row', status: 'SUBMITTED' },
      { id: target, headline: 'Owner-only directory row', status: 'APPROVED', portalDraftPrivate: true, reporterEmail: email },
    ] } });
    show(<ReporterStoriesDrawer open contactId={id} onClose={noop} />);
    await screen.findByRole('alert');
    for (const value of ['Released directory row', 'Owner-only directory row', target, email, '97']) expect(document.body.innerHTML).not.toContain(value);
    expect(api.get.mock.calls).toEqual([[`/community-reporter/contacts/${id}/stories`, { params: { page: 1, limit: 25 } }]]);
    expect(api.post).not.toHaveBeenCalled(); expect(api.patch).not.toHaveBeenCalled();
  });

  it.each(['editor', 'no-contract'])('makes no private reads or actions when access is unavailable (%s)', (condition) => {
    if (condition === 'no-contract') vi.stubEnv('VITE_COMMUNITY_REPORTER_CONTRACT', '');
    else auth.user.role = condition;
    show(<>{drawer()}<JournalistApplications /><ReporterContactDirectory /><ReporterStoriesDrawer open contactId={id} onClose={noop} /></>);
    expect(api.get).not.toHaveBeenCalled();
    expect(screen.queryByText(email)).not.toBeInTheDocument();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it('does not display cached contacts, notes, private stories or forms after role loss', async () => {
    api.get.mockResolvedValue({ data: profile() });
    const rendered = show(drawer());
    await screen.findByText('Contact A');
    click('Private notes'); expect(screen.getByDisplayValue('Internal synthetic note')).toBeInTheDocument();
    auth.user.role = 'editor';
    rendered.rerender(drawer()); // Guard returns before mounting any query or router consumer.
    expect(screen.queryByDisplayValue('Internal synthetic note')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save private note' })).not.toBeInTheDocument();
    expect(api.patch).not.toHaveBeenCalled();
  });

  it('shows only the requested private note patch and does not report a save on an unconfirmed response', async () => {
    api.get.mockResolvedValue({ data: profile() });
    api.patch.mockResolvedValue({ data: { success: true } });
    show(drawer());
    await screen.findByText('Contact A'); click('Private notes');
    fireEvent.change(screen.getByLabelText(/Internal directory notes/), { target: { value: 'Amended note' } });
    click('Save private note');
    await screen.findByRole('alert');
    expect(api.patch).toHaveBeenCalledWith(`/community-reporter/contacts/${id}`, { notes: 'Amended note' });
    expect(screen.queryByText('Private directory note saved.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save private note' })).toBeDisabled();
  });

  it('refuses an ambiguous mailbox correction at 409 and never offers another route or a merge', async () => {
    api.get.mockResolvedValue({ data: profile() });
    api.patch.mockRejectedValue({ response: { status: 409, data: { code: 'VERIFIED_EMAIL_CHANGE_REQUIRED', message: 'synthetic private marker' } } });
    show(drawer()); await screen.findByText('Contact A'); click('Contact');
    fireEvent.change(screen.getByLabelText('Corrected directory email'), { target: { value: 'updated@example.test' } });
    click('Review mailbox correction'); expect(api.patch).not.toHaveBeenCalled(); click('Confirm change');
    await screen.findByText(/server refused a staff correction/i);
    expect(screen.queryByLabelText('Corrected directory email')).not.toBeInTheDocument();
    expect(screen.queryByText('synthetic private marker')).not.toBeInTheDocument();
    expect(api.patch).toHaveBeenCalledTimes(1); expect(api.post).not.toHaveBeenCalled();
  });

  it('requires a checked different destination and an explicit confirmation for directory-only reassignment', async () => {
    api.get.mockImplementation(async (url: string) => ({ data: profile(url.endsWith(target) ? target : id) }));
    api.post.mockResolvedValue({ data: { success: true, fromId: id, toId: target, reassigned: { reporterIdMatches: 3, emailMatches: 0 } } });
    show(drawer()); await screen.findByText('Contact A'); click('Reassign stories');
    const input = screen.getByLabelText('Destination directory contact ID');
    fireEvent.change(input, { target: { value: id } });
    expect(screen.getByRole('button', { name: 'Check destination' })).toBeDisabled();
    fireEvent.change(input, { target: { value: target } }); click('Check destination');
    await screen.findByRole('button', { name: 'Review reassignment' }); click('Review reassignment');
    expect(api.post).not.toHaveBeenCalled(); click('Confirm change');
    await screen.findByText(/3 direct assignments; 0 previously unassigned email matches/);
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.post).toHaveBeenCalledWith(`/community-reporter/contacts/${id}/reassign-stories`, { toContactId: target });
  });

  it('reactivates standing separately, with explicit prior-session and fresh-login guidance', async () => {
    api.get.mockResolvedValueOnce({ data: profile() }).mockResolvedValue({ data: profile(id, 'active', 2) });
    api.post.mockResolvedValue({ data: { ok: true, lookup: { kind: 'objectId', identifier: id },
      contact: { _id: id, status: 'active', verificationLevel: 'revoked', portalAccessEnabled: false, portalAuthVersion: 2 } } });
    show(drawer()); await screen.findByText('Contact A'); click('Standing');
    fireEvent.change(screen.getByLabelText('New standing'), { target: { value: 'active' } }); click('Review standing change'); click('Confirm change');
    await screen.findByText(/Standing set to Active\. Prior-generation credentials are invalid/);
    expect(api.post).toHaveBeenCalledWith(`/community-reporter/reporters/${id}/status`, { status: 'active' });
    expect(screen.queryByText(/sessions restored|portal access granted/i)).not.toBeInTheDocument();
  });

  it('rejects professional verification on its own route, retaining the classification and reporting no suspension or strike', async () => {
    const entry = { id, _id: id, name: 'Applicant', reporterType: 'journalist', verificationLevel: 'pending', status: 'watchlist', ethicsStrikes: 1 };
    api.get.mockResolvedValue({ data: { ok: true, page: 1, total: 1, limit: 25, items: [entry] } });
    api.post.mockResolvedValue({ data: { ok: true, lookup: { kind: 'objectId', identifier: id } } });
    show(<JournalistApplications />); await screen.findByText('Watchlist'); click('Reject verification'); click('Confirm decision');
    await screen.findByText(/Professional verification revoked\. Classification remains journalist; no standing change or ethics strike/);
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it('does not substitute zero totals while unavailable, or approve/publish stories from historical labels', async () => {
    const unresolved = new Promise(() => {});
    api.get.mockReturnValueOnce(unresolved);
    const app = show(<ReporterContactDirectory />);
    expect(screen.getByText('Directory contacts').parentElement).toHaveTextContent('Unavailable');
    app.unmount();
    api.get.mockResolvedValue({ data: { success: true, total: 1, page: 1, limit: 25,
      items: [{ id, headline: 'Synthetic story', status: 'unapproved', approvalState: 'approved', reporterEmail: email }] } });
    show(<ReporterStoriesDrawer open contactId={id} onClose={noop} />);
    const li = (await screen.findByText('Synthetic story')).closest('li')!;
    expect(within(li).getByText(/Review state unavailable/)).toBeInTheDocument();
    expect(within(li).queryByText(/published|approved/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /delete|withdraw/i })).not.toBeInTheDocument();
    expect(screen.queryByText(email)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /story desk/i })).toHaveAttribute('href', '/community/my-stories');
  });

  it('labels the cross-type verification total as directory records, not professional qualifications or verified mailboxes', async () => {
    api.get.mockResolvedValue({ data: { success: true, page: 1, limit: 25, total: 1, viewCount: 1, totalCount: 7, verifiedCount: 5,
      items: [{ id, contactId: id, directoryStatus: 'active', reporterType: 'community', verification: 'verified',
        emailVerified: true, approvedStories: 1, stats: { publishedStories: 9 } }] } });
    show(<ReporterContactDirectory />);
    await waitFor(() => expect(screen.getByText('Directory records marked verified').parentElement).toHaveTextContent('5'));
    const row = screen.getByRole('button', { name: 'Unnamed contact' }).closest('tr')!;
    expect(within(row).getByText('Verified', { exact: false })).toBeInTheDocument();
    expect(within(row).queryByText(/Verified journalist|mailbox verified|verified identity/i)).not.toBeInTheDocument();
    expect(within(row).queryByText('9')).not.toBeInTheDocument();
  });

  it('keeps a directory rebuild explicit and dry-run only, including a malformed result', async () => {
    api.get.mockResolvedValue({ data: { success: true, total: 0, viewCount: 0, page: 1, limit: 25, items: [] } });
    api.post.mockResolvedValueOnce({ data: { success: true, upserted: 0, contactsCreatedOrUpdated: 0, profileEnriched: 0,
      scannedSubmissions: 9, uniqueReporters: 2, skippedNoEmail: 4 } }).mockResolvedValueOnce({ data: { success: true } });
    show(<ReporterContactDirectory />); await screen.findByText('No matching directory contacts on this page.');
    click('Preview directory rebuild'); expect(api.post).not.toHaveBeenCalled();
    click('Run preview only'); await screen.findByText(/9 submissions scanned; 2 email groups/);
    click('Preview directory rebuild'); click('Run preview only'); await screen.findByRole('alert');
    expect(api.post.mock.calls).toEqual(Array(2).fill(['/community-reporter/contacts/rebuild', { dryRun: true }]));
    expect(screen.getByRole('button', { name: 'Preview directory rebuild' })).toBeDisabled();
  });

  it('exports only selected directory labels and counts, not private fields or accounts', async () => {
    api.get.mockResolvedValue({ data: { success: true, total: 2, viewCount: 2, page: 1, limit: 25, items:
      [id, target].map((contactId, i) => ({ id: contactId, contactId, directoryStatus: 'active', rawStatus: i ? 'suspended' : 'active',
        name: `Sample ${i}`, email, approvedStories: 2, publishedStories: 0 })) } });
    const create = vi.fn((_blob: Blob | MediaSource) => 'blob:synthetic-download');
    const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const NativeURL = globalThis.URL;
    vi.stubGlobal('URL', class extends NativeURL { static createObjectURL = create; static revokeObjectURL = vi.fn(); });
    try {
      show(<ReporterContactDirectory />); await screen.findByText('Sample 0');
      fireEvent.change(screen.getByLabelText('Reported standing'), { target: { value: 'active' } });
      expect(screen.queryByText('Sample 1')).not.toBeInTheDocument();
      fireEvent.click(screen.getByLabelText('Select Sample 0')); click('Export selected directory rows (CSV)');
      expect(download).toHaveBeenCalledTimes(1); expect(create).toHaveBeenCalledTimes(1);
      const reader = new FileReader();
      const body = await new Promise<string>((resolve, reject) => {
        reader.onload = () => resolve(String(reader.result)); reader.onerror = reject;
        const [blob] = create.mock.calls[0];
        if (!(blob instanceof Blob)) throw new Error('Directory download was not a CSV Blob.');
        reader.readAsText(blob);
      });
      expect(body).toContain(id); expect(body).not.toContain(target); expect(body).not.toContain('Sample');
      expect(body).not.toContain(email); expect(body).toContain('Unavailable,2,0');
      expect(api.post).not.toHaveBeenCalled();
    } finally { download.mockRestore(); vi.unstubAllGlobals(); }
  });

  it('does not open a private profile for email, ambiguous reporterKey or name in a link', async () => {
    api.get.mockResolvedValue({ data: { success: true, page: 1, limit: 25, total: 0, viewCount: 0, items: [] } });
    show(<ReporterContactDirectory />, '/community/reporter-contacts?reporterKey=synthetic%40example.test&open=1');
    await waitFor(() => expect(screen.getByText('No matching directory contacts on this page.')).toBeInTheDocument());
    expect(api.get).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
