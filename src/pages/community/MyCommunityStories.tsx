import { useCallback, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { useEditorialAccess } from '@/hooks/useEditorialAccess';
import { useNotify } from '@/components/ui/toast-bridge';
import ConfirmModal from '@/components/ui/ConfirmModal';
import StoryDeskSummaryCards from '@/components/community/StoryDeskSummaryCards';
import StoryDeskTable, { actionLabels, type StoryDeskColumns, type StoryDeskGroup } from '@/components/community/StoryDeskTable';
import StoryDeskTimeline from '@/components/community/StoryDeskTimeline';
import { deskQuery, initialFilters, StoryDeskFilters } from '@/components/community/StoryDeskFilters';
import { StoryDeskPager } from '@/components/community/StoryDeskPager';
import { useStoryDeskRead } from '@/components/community/useStoryDeskRead';
import { fetchCommunityStories, publicationLabels, type StoryDeskRow } from '@/lib/communityReporter/api';
import { isReporterContractReady, reporterActionError, reporterCanManage } from '@/lib/communityReporter/phase5Contract';
import { canPerformDeskAction, performDeskAction, type DeskAction } from '@/lib/api/communityStoryDeskActions';

type View = 'Table' | 'Timeline' | 'Deleted';
type Group = 'None' | 'Month' | 'Year' | 'Reporter' | 'Review' | 'Category';
const columnLabels: Record<keyof StoryDeskColumns, string> = {
  district: 'District', state: 'State', views: 'Views', reporterEmail: 'Reporter email', sourceId: 'Source ID',
};

function groupPage(items: StoryDeskRow[], by: Group): StoryDeskGroup[] {
  const groups = new Map<string, StoryDeskGroup>();
  for (const row of items) {
    const d = new Date(row.createdAt);
    const valid = Number.isFinite(d.getTime());
    const key = by === 'Month' ? (valid ? d.toLocaleString(undefined, { month: 'long', year: 'numeric' }) : 'Unknown month')
      : by === 'Year' ? (valid ? String(d.getFullYear()) : 'Unknown year')
      : by === 'Reporter' ? row.reporterName || 'Unknown reporter'
      : by === 'Category' ? row.category || 'No category'
      : by === 'Review' ? row.reviewStatus : 'Current page';
    if (!groups.has(key)) groups.set(key, { key, label: key, items: [] });
    groups.get(key)!.items.push(row);
  }
  return Array.from(groups.values());
}

const actionDescriptions: Record<DeskAction, string> = {
  trash: 'Move this submission record to Deleted? It can be restored. This is not a rejection.',
  restore: 'Restore this submission record from Deleted? Its previous review decision is not a new approval.',
  permanent: 'Permanently remove this submission record from Deleted? This cannot be undone.',
};

export default function MyCommunityStories() {
  if (!isReporterContractReady()) return <p role="status">Story Desk unavailable until the corrected Backend is verified.</p>;
  return <StoryDesk />;
}

function StoryDesk() {
  const { user } = useAuth();
  const cms = useEditorialAccess();
  const cmsScope = cms.canManageNews ? 'manage' : cms.canReadOwnDrafts ? 'own' : null;
  const navigate = useNavigate();
  const notify = useNotify();
  const [view, setView] = useState<View>('Table');
  const [group, setGroup] = useState<Group>('None');
  const [page, setPage] = useState(1);
  const [filters, setFilters] = useState(initialFilters);
  const [columns, setColumns] = useState<StoryDeskColumns>({
    district: false, state: false, views: false, reporterEmail: false, sourceId: false,
  });
  const deleted = view === 'Deleted';
  const query = useMemo(() => deskQuery(filters, deleted, page), [filters, deleted, page]);
  const read = useCallback((signal: AbortSignal) => fetchCommunityStories(query, signal), [query]);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const { data, loading, error, refresh } = useStoryDeskRead(needsRefresh ? null : read);
  const groups = useMemo(() => groupPage(data?.items ?? [], group), [data, group]);
  const [target, setTarget] = useState<{ action: DeskAction; row: StoryDeskRow } | null>(null);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [notice, setNotice] = useState<string | null>(null);
  const currentRow = target && data?.items.find(r => r === target.row);

  function choose(action: DeskAction, row: StoryDeskRow) {
    if (inFlight.current || !canPerformDeskAction(action, row, user?.role)) return;
    setTyped(''); setTarget({ action, row }); setNotice(null);
  }
  async function confirm() {
    if (!target || !currentRow || inFlight.current || !canPerformDeskAction(target.action, currentRow, user?.role) ||
        (target.action === 'permanent' && typed !== 'DELETE')) return;
    inFlight.current = true; setBusy(true);
    try {
      await performDeskAction(target.action, currentRow, user?.role);
      const message = { trash: 'Record moved to Deleted.', restore: 'Record restored.', permanent: 'Record permanently deleted.' }[target.action];
      setNotice(message); notify.ok(message); refresh();
    } catch (e) {
      // A malformed/lost receipt can follow a committed write. Pause until an explicit fresh read.
      setNeedsRefresh(true);
      const message = reporterActionError(e);
      setNotice(message); notify.err(message);
    } finally {
      inFlight.current = false; setBusy(false); setTarget(null); setTyped('');
    }
  }
  const scope = `${deleted ? 'Deleted records' : 'Non-Deleted list'} · ${!deleted && query.status ? query.status : 'all review states'} · ${
    query.publicationStatus === 'not_published' ? 'no verified public edition' : query.publicationStatus ? publicationLabels[query.publicationStatus] : 'all publication states'}`;
  const extraFilters = (['search', 'reporter', 'category', 'language', 'city', 'district', 'state'] as const)
    .filter(key => query[key] !== undefined);

  return <main className="mx-auto max-w-[1400px] space-y-4 px-6 py-4">
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div><h1 className="text-2xl font-semibold">Community Story Desk</h1>
        <p className="text-sm text-slate-600">Review submitted stories, including anonymous intake. Private reporter drafts never enter this desk. Directory attribution is not proof of account ownership.</p>
        <p className="text-sm text-slate-600">Approval and CMS drafts are not publication. Live content is managed in{' '}
          {cms.canManageNews ? <Link className="underline" to="/admin/manage-news">Manage News Articles</Link> : 'Manage News Articles'}.</p>
      </div>
      <button className="rounded border px-3 py-1.5" disabled={busy}
        onClick={() => { setNeedsRefresh(false); setNotice(null); refresh(); }}>Refresh</button>
    </header>
    <StoryDeskSummaryCards result={data} loading={loading} scope={scope} />
    <p className="text-xs text-slate-600">
      {extraFilters.length ? `Additional applied filters: ${extraFilters.join(', ')}. ` : ''}
      {filters.dateFrom || filters.dateTo ? `Created ${filters.dateFrom || '(no start date)'} through ${filters.dateTo || '(no end date)'} (local time). ` : 'All dates. '}
      Totals count matching submission IDs, not editions, lifetime receipts or registered accounts. Grouping affects only this page.
    </p>
    <div className="flex flex-wrap items-center gap-2">
      {(['Table', 'Timeline', 'Deleted'] as const).map(v => <button key={v} aria-pressed={v === view} disabled={busy}
        className={`rounded border px-3 py-1.5 ${v === view ? 'bg-slate-900 text-white' : 'bg-white'}`}
        onClick={() => { setTarget(null); setView(v); if ((v === 'Deleted') !== deleted) setPage(1); }}>{v}</button>)}
      <label className="ml-auto">Group page by <select value={group} onChange={e => setGroup(e.target.value as Group)}>
        {['None', 'Month', 'Year', 'Reporter', 'Review', 'Category'].map(v => <option key={v}>{v}</option>)}
      </select></label>
    </div>
    <StoryDeskFilters applied={filters} deleted={deleted} onApply={f => { setTarget(null); setPage(1); setFilters(f); }} />
    <fieldset className="flex flex-wrap gap-4 text-sm"><legend>Optional columns</legend>
      {(Object.keys(columnLabels) as (keyof StoryDeskColumns)[]).map(key => <label key={key}>
        <input type="checkbox" checked={columns[key]} onChange={e => setColumns({ ...columns, [key]: e.target.checked })} /> {columnLabels[key]}
      </label>)}
    </fieldset>
    {!reporterCanManage(user?.role) && <p className="text-xs">Record removal and restoration require Founder/Admin and the effective queue grant.</p>}
    {notice && <p role="status">{notice}</p>}
    {needsRefresh ? <p role="alert">Actions paused. Refresh the authorized view before continuing.</p>
      : error ? <p role="alert">{error}</p>
      : loading ? <p role="status">Loading community stories…</p>
      : data && <>
        <StoryDeskPager page={data.page} pages={data.pages} onPage={setPage} />
        {!data.items.length ? <p>No records on this page for the applied filters.</p>
          : view === 'Timeline' ? <StoryDeskTimeline groups={groups} onView={r => navigate(`/admin/community-reporter/${r.id}?from=my-stories`)} />
          : <StoryDeskTable groups={groups} columns={columns} role={user?.role} cmsScope={cmsScope} onAction={choose} />}
      </>}
    <ConfirmModal open={!!target && !!currentRow} title={target ? actionLabels[target.action] : ''}
      confirmLabel={target ? actionLabels[target.action] : ''} confirmVariant={target?.action === 'restore' ? 'primary' : 'danger'}
      confirmBusyLabel={busy ? 'Working…' : undefined}
      confirmDisabled={busy || !target || !currentRow || !canPerformDeskAction(target.action, currentRow, user?.role) ||
        (target.action === 'permanent' && typed !== 'DELETE')}
      onCancel={() => { if (!inFlight.current) setTarget(null); }} onConfirm={confirm}>
      {target && <div className="space-y-2"><p>{actionDescriptions[target.action]}</p>
        <p className="font-semibold">{target.row.headline || target.row.id}</p>
        <p>This changes only the submission record. It does not delete or unpublish a linked article.</p>
        {target.action === 'permanent' && <label>Type DELETE to confirm <input className="rounded border"
          autoComplete="off" spellCheck={false} value={typed} disabled={busy} onChange={e => setTyped(e.target.value)} /></label>}
      </div>}
    </ConfirmModal>
  </main>;
}
