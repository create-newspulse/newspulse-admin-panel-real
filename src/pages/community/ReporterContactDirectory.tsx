import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import ConfirmModal from '@/components/ui/ConfirmModal';
import ReporterProfileDrawer from '@/components/community/ReporterProfileDrawer';
import ReporterStoriesDrawer from '@/components/community/ReporterStoriesDrawer';
import {
  button, DirectoryGate, directoryKey, field, Pagination, privateQuery, useDirectoryOperation, type DirectoryScope,
} from '@/components/community/ReporterDirectoryControls';
import { changeDirectoryVisibility, listReporterContacts, previewDirectoryRebuild, type DirectoryQuery } from '@/lib/api/reporterDirectory';
import {
  objectId, standingLabel, standings, typeLabel, verificationLabel, verificationLabels, verificationLevels, type DirectoryView,
} from '@/lib/communityReporter/directoryContract';
import { reporterActionError } from '@/lib/communityReporter/phase5Contract';

export default function ReporterContactDirectory() {
  return <DirectoryGate>{scope => <Directory scope={scope} />}</DirectoryGate>;
}

function Directory({ scope }: { scope: DirectoryScope }) {
  const qc = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(location.search);
  const linkedId = params.get('contactId');
  const [profileId, setProfileId] = useState<string | null>(null);
  const currentProfileId = profileId ?? (objectId(linkedId) ? linkedId : null);
  const [storiesId, setStoriesId] = useState('');
  const [view, setView] = useState<DirectoryView>('active');
  const [draft, setDraft] = useState<DirectoryQuery>({});
  const [filters, setFilters] = useState<DirectoryQuery>({});
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string[]>([]);
  const [confirm, setConfirm] = useState<'hide' | 'restore' | 'delete'>();
  const [previewOpen, setPreviewOpen] = useState(false);
  const [pageFilters, setPageFilters] = useState({ standing: '', beat: '', areaType: '' });
  const operation = useDirectoryOperation();
  const base = directoryKey(scope);
  const query = useQuery({
    ...privateQuery, queryKey: [...base, 'list', view, filters, page], enabled: !operation.denied,
    queryFn: () => listReporterContacts({ ...filters, page }, { view, role: scope.role }),
  });
  const setQuery = (newView: DirectoryView, newFilters: DirectoryQuery, newPage = 1) => {
    setView(newView); setFilters(newFilters); setPage(newPage); setSelected([]); setConfirm(undefined);
  };
  function changePageFilter(key: keyof typeof pageFilters, value: string) {
    setPageFilters({ ...pageFilters, [key]: value }); setSelected([]); setConfirm(undefined);
  }
  function closeProfile() {
    setProfileId(null);
    if (linkedId) navigate({ pathname: location.pathname, search: '' }, { replace: true });
  }
  async function reload() {
    const result = await query.refetch();
    if (result.isSuccess) { setSelected([]); setConfirm(undefined); operation.reviewed(); }
  }
  async function applySelection() {
    const action = confirm;
    if (!action || !query.data || query.isFetching || operation.disabled) return;
    setConfirm(undefined);
    const ids = query.data.rows.filter(row => row.directoryStatus === view && selected.includes(row.id)).map(row => row.id);
    if (!ids.length || ids.length !== selected.length) return;
    await operation.run(async () => {
      const result = await changeDirectoryVisibility(action, ids, view, scope.role, action === 'delete' ? true : undefined);
      setSelected([]);
      void qc.invalidateQueries({ queryKey: base });
      const verb = action === 'hide' ? 'removed from directory' : action === 'restore' ? 'restored to directory' : 'permanently deleted';
      return { message: `${result.applied} ${verb}; ${result.skipped} skipped by the server.`, review: result.skipped > 0 };
    });
  }

  if (operation.denied) return <p role="alert">{operation.message}</p>;
  const data = !query.isError ? query.data : undefined;
  const disabled = operation.disabled || query.isFetching || !data;
  const visible = data?.rows.filter(row => (!pageFilters.standing || row.status === pageFilters.standing) &&
    (!pageFilters.beat || row.primaryBeat?.toLowerCase().includes(pageFilters.beat.trim().toLowerCase())) &&
    (!pageFilters.areaType || row.areaType?.toLowerCase().includes(pageFilters.areaType.trim().toLowerCase()))) ?? [];
  function exportSelected() {
    if (!data || disabled) return;
    const rows = data.rows.filter(r => selected.includes(r.id));
    if (!rows.length || rows.length !== selected.length) return;
    const csv = ['Directory contact ID,Directory visibility,Recorded type,Verification flag,Standing,Matched records,Approved,Verified public',
      ...rows.map(r => [r.id, r.directoryStatus, r.reporterType, r.verificationLevel, r.status, r.totalStories, r.approvedStories, r.publishedStories]
        .map(v => v ?? 'Unavailable').join(','))].join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
    const link = document.createElement('a');
    link.href = url; link.download = 'reporter-directory-selection.csv';
    try { document.body.appendChild(link); link.click(); }
    finally { link.remove(); URL.revokeObjectURL(url); }
  }
  return <main className="mx-auto max-w-7xl space-y-5 px-6 py-5">
    <header>
      <h1 className="text-3xl font-bold">Reporter Contact Directory</h1>
      <p className="text-sm text-slate-600">Staff directory records, not unique people or registered accounts. Recorded reporter type may be self-declared.
        A contact email is not proof of mailbox control, professional verification or private story ownership.</p>
    </header>
    {query.isError ? <p role="alert">{reporterActionError(query.error)}</p> : !data && <p>Loading directory…</p>}
    {operation.message && <p role={operation.needsReview ? 'alert' : 'status'}>{operation.message}</p>}
    <dl className="grid gap-2 sm:grid-cols-3 lg:grid-cols-5">
      {([
        ['Directory contacts', data?.stats.totalReporters], ['Directory records marked verified', data?.stats.verified],
        ['Missing phone', data?.stats.missingPhone], ['Missing location', data?.stats.missingLocation],
        ['Contacts with recorded activity this month (UTC)', data?.stats.activeThisMonth],
        ['New contacts this month (UTC)', data?.stats.newThisMonth],
      ] as const).map(([label, value]) => <div key={label} className="rounded border p-2">
        <dt className="text-sm">{label}</dt><dd className="font-bold">{value ?? 'Unavailable'}</dd>
      </div>)}
    </dl>
    <div className="flex flex-wrap items-center gap-2">
      {(['active', 'removed'] as const).map(v => <button key={v} className={button} aria-pressed={view === v} disabled={operation.pending}
        onClick={() => setQuery(v, filters)}>{v === 'active' ? 'Listed' : 'Removed'} ({(v === 'active' ? data?.stats.activeCount : data?.stats.removedCount) ?? 'Unavailable'})</button>)}
      <button className={button} disabled={query.isFetching || operation.pending} onClick={() => void reload()}>Refresh directory</button>
      <button className={button} disabled={disabled} onClick={() => setPreviewOpen(true)}>Preview directory rebuild</button>
    </div>
    <form className="grid gap-2 rounded border p-3 sm:grid-cols-3" onSubmit={e => { e.preventDefault(); setQuery(view, draft); }}>
      <label>Search directory<input className={field} autoComplete="off" value={draft.q || ''} onChange={e => setDraft({ ...draft, q: e.target.value })} /></label>
      <label>Verification<select className={field} value={draft.verification ?? ''} onChange={e => setDraft({ ...draft, verification: verificationLevels.find(v => v === e.target.value) })}>
        <option value="">All levels</option>{verificationLevels.map(v => <option value={v} key={v}>{verificationLabels[v]}</option>)}
      </select></label>
      <label>Reporter type<select className={field} value={draft.type ?? ''} onChange={e => setDraft({ ...draft, type: e.target.value === 'community' || e.target.value === 'journalist' ? e.target.value : undefined })}>
        <option value="">All types</option><option value="community">Community reporter</option><option value="journalist">Journalist</option>
      </select></label>
      {(['country', 'state', 'district', 'city'] as const).map(f => <label key={f} className="capitalize">{f}
        <input className={field} value={draft[f] || ''} onChange={e => setDraft({ ...draft, [f]: e.target.value.trimStart() })} />
      </label>)}
      <label><input type="checkbox" checked={!!draft.missingPhone} onChange={e => setDraft({ ...draft, missingPhone: e.target.checked || undefined })} /> Missing phone</label>
      <label><input type="checkbox" checked={!!draft.missingLocation} onChange={e => setDraft({ ...draft, missingLocation: e.target.checked || undefined })} /> Missing location</label>
      <div className="space-x-2">
        <button className={button} type="submit" disabled={operation.pending}>Apply filters</button>
        <button className={button} type="button" disabled={operation.pending} onClick={() => {
          setDraft({}); setPageFilters({ standing: '', beat: '', areaType: '' }); setQuery(view, {});
        }}>Clear filters</button>
      </div>
    </form>
    {data && <>
      <fieldset className="flex flex-wrap gap-2"><legend>Filter this page only ({visible.length} of {data.rows.length} loaded rows)</legend>
        <label>Reported standing<select className={field} value={pageFilters.standing} onChange={e => changePageFilter('standing', e.target.value)}>
          <option value="">All</option>{standings.map(s => <option value={s} key={s}>{standingLabel(s)}</option>)}
        </select></label>
        <label>Primary beat<input className={field} value={pageFilters.beat} onChange={e => changePageFilter('beat', e.target.value)} /></label>
        <label>Area type<input className={field} value={pageFilters.areaType} onChange={e => changePageFilter('areaType', e.target.value)} /></label>
      </fieldset>
      <div className="flex flex-wrap items-center gap-2">
        <span>{selected.length} selected</span>
        <button className={button} disabled={disabled || !selected.length} onClick={exportSelected}>Export selected directory rows (CSV)</button>
        {view === 'active' ? <button className={button} disabled={disabled || selected.length !== 1} onClick={() => setConfirm('hide')}>Remove from directory</button> :
          <><button className={button} disabled={disabled || selected.length !== 1} onClick={() => setConfirm('restore')}>Restore directory listing</button>
            <button className={button} disabled={disabled || selected.length !== 1} onClick={() => setConfirm('delete')}>Delete removed contact permanently</button></>}
      </div>
      <p className="text-xs">Select one contact to change directory visibility. Bulk changes are unavailable. The selected-row CSV contains directory IDs, recorded labels and counts. It excludes names, email, phone and private notes.</p>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead><tr>{['Select', 'Directory contact', 'Location', 'Recorded type / directory verification', 'Reported standing', 'Matches', 'Approved', 'Verified public', 'Actions'].map(h => <th key={h} className="p-2">{h}</th>)}</tr></thead>
          <tbody>{visible.map(row => <tr key={row.id} className="border-t">
            <td className="p-2"><input type="checkbox" disabled={disabled} aria-label={`Select ${row.name ?? row.id}`} checked={selected.includes(row.id)}
              onChange={e => setSelected(e.target.checked ? [...selected, row.id] : selected.filter(id => id !== row.id))} /></td>
            <td className="p-2"><button className="text-blue-700 underline" onClick={() => setProfileId(row.id)}>{row.name ?? 'Unnamed contact'}</button>
              <small className="block font-mono">{row.id}</small></td>
            <td className="p-2">{[row.city, row.district, row.state, row.country].filter(Boolean).join(', ') || 'Unavailable'}</td>
            <td className="p-2">{typeLabel(row.reporterType)}<br />{verificationLabel(row.verificationLevel, row.reporterType)}</td>
            <td className="p-2">{standingLabel(row.status)}</td>
            <td className="p-2">{row.totalStories ?? 'Unavailable'}</td><td className="p-2">{row.approvedStories ?? 'Unavailable'}</td><td className="p-2">{row.publishedStories ?? 'Unavailable'}</td>
            <td className="p-2"><button className={button} onClick={() => setStoriesId(row.id)}>Story matches</button></td>
          </tr>)}</tbody>
        </table>
      </div>
      {!visible.length && <p>No matching directory contacts on this page.</p>}
      <Pagination {...data} change={next => setQuery(view, filters, next)} disabled={operation.pending} />
    </>}
    <ConfirmModal open={previewOpen} title="Preview the existing directory rebuild?" confirmLabel="Run preview only"
      description="Scans historical records without updating contacts. An email group is not a registered account. Applying a rebuild is withheld because historical matches cannot establish identity."
      confirmDisabled={disabled} onCancel={() => setPreviewOpen(false)} onConfirm={() => {
        if (disabled) return;
        setPreviewOpen(false);
        void operation.run(async () => {
          const result = await previewDirectoryRebuild(scope.role);
          return { message: `Preview only: ${result.scanned} submissions scanned; ${result.groups} email groups; ${result.skipped} without email. No directory writes reported.` };
        });
      }} />
    <ConfirmModal open={!!confirm} title={`${confirm === 'delete' ? 'Permanently delete' : confirm === 'restore' ? 'Restore to directory' : 'Remove from directory'}: ${selected.length} contact(s)?`}
      description={confirm === 'delete' ? 'Permanently delete the selected removed contact records and detach their directory dependencies. This cannot be undone.'
        : 'Only directory visibility changes. This does not change account standing or grant private story access.'}
      confirmLabel={confirm === 'delete' ? 'Confirm permanent deletion' : 'Confirm directory change'} confirmDisabled={disabled}
      confirmVariant={confirm === 'delete' ? 'danger' : 'primary'} onCancel={() => setConfirm(undefined)} onConfirm={() => void applySelection()} />
    {!query.isError && <>
      <ReporterProfileDrawer open={!!currentProfileId} contactId={currentProfileId} onClose={closeProfile} />
      <ReporterStoriesDrawer open={!!storiesId} contactId={storiesId} onClose={() => setStoriesId('')} />
    </>}
  </main>;
}
