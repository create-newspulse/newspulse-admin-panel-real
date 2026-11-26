import { useCallback, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { listReporterStoriesForAdmin } from '@/lib/community';
import { isStoryId } from '@/lib/communityReporter/api';
import { isReporterContractReady } from '@/lib/communityReporter/phase5Contract';
import { deskDate } from '@/components/community/StoryDeskTable';
import { StoryDeskPager } from '@/components/community/StoryDeskPager';
import { useStoryDeskRead } from '@/components/community/useStoryDeskRead';

export default function ReporterStoriesAdmin() {
  const location = useLocation();
  const supplied: unknown = location.state?.reporterKey ?? new URLSearchParams(location.search).get('reporterKey');
  // Older links contained mailboxes. They are not stable contact IDs; never send them to a fallback.
  return <History key={location.key} initial={isStoryId(supplied) ? supplied : ''} />;
}

function History({ initial }: { initial: string }) {
  const [input, setInput] = useState(initial);
  const [contactId, setContactId] = useState(initial);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const read = useCallback((signal: AbortSignal) => listReporterStoriesForAdmin(contactId, page, 25, signal), [contactId, page]);
  const ready = isReporterContractReady();
  const { data, error, loading, refresh } = useStoryDeskRead(ready && isStoryId(contactId) ? read : null);
  const shown = data?.items.filter(row => row.headline.toLowerCase().includes(search.trim().toLowerCase()) &&
    (!status || row.status === status)) ?? [];
  return <main className="mx-auto max-w-6xl space-y-5 px-6 py-4">
    <Link className="text-sm underline" to="/community/reporter-contacts">← Reporter Contact Directory</Link>
    <h1 className="text-3xl font-bold">Reporter story history</h1>
    <p>Staff directory history, not a reporter’s private My Stories. Records matched to a contact do not establish a registered account or authorship.</p>
    <form className="flex flex-wrap items-center gap-3" onSubmit={e => {
      e.preventDefault();
      if (!isStoryId(input.trim()) || !ready) return;
      setPage(1); setSearch(''); setStatus(''); setContactId(input.trim());
      if (input.trim() === contactId && page === 1) refresh();
    }}>
      <label>Directory contact ID <input value={input} autoComplete="off" className="rounded border px-2 py-1"
        onChange={e => setInput(e.target.value)} /></label>
      <button className="rounded border px-3 py-1" disabled={!ready || !isStoryId(input.trim())}>Load</button>
    </form>
    {!ready ? <p role="status">History unavailable until the corrected Backend is verified.</p>
      : !contactId ? <p>Choose a persisted contact ID from the directory. Email and name lookups are not used here.</p>
      : loading ? <p role="status">Loading story history…</p>
      : error ? <div role="alert">{error} <button onClick={refresh}>Refresh history</button></div>
      : data && <>
        <p className="text-sm">Loaded directory contact ID: {contactId}</p>
        <p>Directory-matched records (server total): <strong>{data.total}</strong> · Loaded on this page: {data.items.length}</p>
        <div className="flex flex-wrap gap-4">
          <label>Filter this page by headline <input className="rounded border" value={search} onChange={e => setSearch(e.target.value)} /></label>
          <label>Stored workflow label on this page <select value={status} onChange={e => setStatus(e.target.value)}>
            <option value="">All</option>
            {[...new Set(data.items.map(r => r.status).filter((s): s is string => !!s))].map(s => <option key={s}>{s}</option>)}
          </select></label>
        </div>
        <StoryDeskPager page={data.page} pages={data.pages} onPage={p => { setPage(p); setStatus(''); }} />
        {shown.length ? <div className="overflow-x-auto rounded border bg-white p-3">
          <table className="w-full text-left text-sm">
            <thead><tr>{['Headline', 'Stored workflow label', 'Category', 'Created', 'Updated', 'Action'].map(label => <th key={label}>{label}</th>)}</tr></thead>
            <tbody>{shown.map(row => <tr key={row.id} className="border-t">
              <td>{row.headline || 'Untitled'}</td><td>{row.status ?? 'Unavailable'}</td><td>{row.category ?? '—'}</td>
              <td>{deskDate(row.createdAt)}</td><td>{deskDate(row.updatedAt)}</td>
              <td><Link className="underline" to={`/admin/community-reporter/${row.id}`} state={{ reporterKey: contactId }}>View review details</Link></td>
            </tr>)}</tbody>
          </table></div> : <p>No matching rows on this page.</p>}
      </>}
    <p className="text-sm">Publication and deletion permissions are unavailable in this history response. Use the{' '}
      <Link className="underline" to="/community/my-stories">Community Story Desk</Link> for verified publication and individual record actions.</p>
  </main>;
}
