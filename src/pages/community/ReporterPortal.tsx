import { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { fetchCommunityStats } from '@/lib/communityAdminApi';
import { fetchCommunityStories, publicationLabels, type CommunityStoriesQuery } from '@/lib/communityReporter/api';
import { isReporterContractReady, reporterCanManage, reporterIsFounder } from '@/lib/communityReporter/phase5Contract';
import { deskDate } from '@/components/community/StoryDeskTable';
import StoryStatusPill from '@/components/community/StoryStatusPill';
import { useStoryDeskRead } from '@/components/community/useStoryDeskRead';

const cohorts = {
  current: { label: 'Received submissions (currently not deleted)', filter: {} },
  pending: { label: 'Submitted stories under review', filter: { status: 'pending' } },
  approved: { label: 'Approved submissions', filter: { status: 'approved' } },
  draft: { label: 'Linked CMS drafts', filter: { publicationStatus: 'draft' } },
  published: { label: 'Verified public stories (distinct submissions)', filter: { publicationStatus: 'published' } },
  rejected: { label: 'Rejected submissions (retained)', filter: { status: 'rejected' } },
  withdrawn: { label: 'Withdrawn submissions', filter: { status: 'withdrawn' } },
  deleted: { label: 'Deleted submission records', filter: { status: 'deleted' } },
} as const satisfies Record<string, { label: string; filter: CommunityStoriesQuery }>;
type Cohort = keyof typeof cohorts;

export default function ReporterPortal() {
  const { user } = useAuth();
  // ReporterAreaRoute checks both effective modules before mounting this screen.
  if (!reporterCanManage(user?.role)) return <p role="alert">Reporter Portal oversight requires Founder/Admin access.</p>;
  if (!isReporterContractReady()) return <p role="status">Reporter Portal oversight unavailable until the corrected Backend is verified.</p>;
  return <PortalOversight founder={reporterIsFounder(user?.role)} />;
}

function PortalOversight({ founder }: { founder: boolean }) {
  const [selected, setSelected] = useState<Cohort>('pending');
  const stats = useStoryDeskRead(fetchCommunityStats);
  const read = useCallback(async (signal: AbortSignal) => {
    // The server returns a page, not an aggregate-only endpoint. Load only the preview being shown.
    const page = await fetchCommunityStories({ ...cohorts[selected].filter, page: 1, limit: 5 }, signal);
    return {
      total: page.total,
      items: page.items.map(({ id, headline, reviewStatus, publicationStatus, createdAt }) =>
        ({ id, headline, reviewStatus, publicationStatus, createdAt })),
    };
  }, [selected]);
  const preview = useStoryDeskRead(read);
  if (stats.denied || preview.denied) return <main className="mx-auto max-w-6xl space-y-3 px-6 py-4">
    <h1 className="text-2xl font-bold">Reporter Portal Admin</h1>
    <p role="alert">{stats.denied ? stats.error : preview.error}</p>
    <Link className="underline" to="/community">Back to Community Hub</Link>
  </main>;
  const missing = stats.loading ? 'Loading…' : 'Unavailable';
  return <main className="mx-auto max-w-6xl space-y-6 px-6 py-4">
    <header><Link className="text-sm underline" to="/community">Community Hub</Link>
      <h1 className="mt-2 text-2xl font-bold">Reporter Portal Admin</h1>
      <p className="text-sm">{founder ? 'Founder' : 'Admin'} oversight of Community submission records. This is not an individual reporter’s authenticated portal.</p>
    </header>
    <section className="space-y-3 rounded-xl border bg-white p-4">
      <h2 className="text-lg font-semibold">Account and directory counts</h2>
      <dl className="grid gap-3 sm:grid-cols-2">
        <Metric label="Registered reporter accounts" value="Unavailable" />
        <Metric label="Suspended reporter accounts" value="Unavailable" />
        <Metric label="Directory contact records (all)" value={stats.data?.directoryContacts ?? missing} />
        <Metric label="Directory contacts marked verified (all types)" value={stats.data?.directoryContactsMarkedVerified ?? missing} />
      </dl>
      <p className="text-sm text-slate-600">No registered-account or suspension aggregate is supplied. Directory records, verification flags and contact standing do not establish these figures.</p>
      {stats.error && <p role="alert">{stats.error}</p>}
      <div className="flex gap-4 text-sm underline">
        <Link to="/community/reporter-contacts">Reporter Contact Directory</Link><Link to="/community/reporter">Review Queue</Link>
      </div>
    </section>
    <section className="space-y-4 rounded-xl border bg-white p-4">
      <h2 className="text-lg font-semibold">Recent stories preview</h2>
      <p className="text-sm">Select a cohort to see its all-dates server total and latest records. Review and publication counts can overlap. Public editions of one submission count once. Deleted is a separate list, not a rejection decision.</p>
      <div className="flex flex-wrap items-end gap-3">
        <label>Story cohort <select className="rounded border p-1.5 text-sm" value={selected} onChange={e => setSelected(e.target.value as Cohort)}>
          {Object.entries(cohorts).map(([key, item]) => <option value={key} key={key}>{item.label}</option>)}
        </select></label>
        <button type="button" className="rounded border px-3 py-1.5 text-sm" onClick={() => { stats.refresh(); preview.refresh(); }}>Refresh</button>
      </div>
      <dl className="grid gap-3 sm:grid-cols-3">
        <Metric label={`${cohorts[selected].label} — server total`} value={preview.data?.total ?? (preview.loading ? 'Loading…' : 'Unavailable')} />
        <Metric label="Records in this preview" value={preview.data?.items.length ?? (preview.loading ? 'Loading…' : 'Unavailable')} />
        <Metric label="Submissions received (lifetime, excluding private drafts)" value="Unavailable" />
      </dl>
      <p className="text-xs text-slate-600">Saving a private reporter draft does not submit a story or increase these totals. Linked CMS drafts are editorial records, not public stories. The current submission list is not a lifetime receipts ledger. Except for Deleted, these are the Story Desk’s non-Deleted cohorts.</p>
      {preview.error && <p role="alert">{preview.error}</p>}
      {preview.data && (preview.data.items.length ? <table className="w-full text-left text-sm">
        <thead><tr>{['Headline', 'Review', 'Publication', 'Created'].map(label => <th key={label}>{label}</th>)}</tr></thead>
        <tbody>{preview.data.items.map(r => <tr key={r.id} className="border-t">
          <td><Link to={`/admin/community-reporter/${r.id}`}>{r.headline || 'Untitled'}</Link></td>
          <td><StoryStatusPill status={r.reviewStatus} /></td><td>{publicationLabels[r.publicationStatus]}</td><td>{deskDate(r.createdAt)}</td>
        </tr>)}</tbody>
      </table> : <p>No matching records in this cohort.</p>)}
    </section>
    <nav className="flex flex-wrap gap-3">
      <Link className="rounded border px-4 py-2" to="/community/my-stories">Open Community Story Desk</Link>
      <Link className="rounded border px-4 py-2" to="/community/submit">Open public submit form</Link>
    </nav>
  </main>;
}

function Metric({ label, value }: { label: string; value: string | number }) {
  return <div className="rounded-lg bg-slate-50 p-3"><dt className="text-xs text-slate-600">{label}</dt>
    <dd className="text-lg font-semibold">{value}</dd></div>;
}
