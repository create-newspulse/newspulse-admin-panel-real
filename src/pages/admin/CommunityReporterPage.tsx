import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { decideSubmission, listCommunityReporterQueue, objectId, reviewable } from '@/api/adminCommunityReporterApi';
import { useAuth } from '@/context/AuthContext';
import { useEditorialAccess } from '@/hooks/useEditorialAccess';
import { reporterActionError, reporterCanManage, reporterIsFounder } from '@/lib/communityReporter/phase5Contract';
import { formatLocation } from '@/lib/communityReporterUtils';
import { EditorialScopeError } from '@/lib/communityReporter/editorialScope';
import type { CommunitySubmission } from '@/types/CommunitySubmission';

const pageSize = 20;
const button = 'rounded border px-3 py-1 text-sm disabled:opacity-50';
const dedicatedYouth = (s: CommunitySubmission) => s.sourceType === 'youth_pulse';
const youth = (s: CommunitySubmission) => dedicatedYouth(s) || s.desk === 'youth-pulse';
const ordinary = (s: CommunitySubmission) => s.sourceType === 'community_reporter';
function risk(s: CommunitySubmission) {
  if (s.flags?.includes('ai_error') || typeof s.riskScore !== 'number' || !Number.isFinite(s.riskScore)
    || s.riskScore < 0 || s.riskScore > 100 || (s.riskScore === 0 && !s.aiBody && !s.aiTitle)) return 'Not reviewed';
  return s.riskScore <= 30 ? 'Low' : s.riskScore <= 70 ? 'Medium' : 'High';
}

export default function CommunityReporterPage() {
  const { user } = useAuth();
  const cms = useEditorialAccess();
  const [view, setView] = useState<'pending' | 'rejected'>('pending');
  const [page, setPage] = useState(1);
  const [version, reload] = useState(0);
  const [result, setResult] = useState<Awaited<ReturnType<typeof listCommunityReporterQueue>> | null>(null);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [blocked, setBlocked] = useState(false);
  const [message, setMessage] = useState('');
  const [linked, setLinked] = useState<string | null>(null);
  const [priority, setPriority] = useState('');
  const [riskFilter, setRiskFilter] = useState('');
  const [source, setSource] = useState('');
  const [picks, setPicks] = useState(false);
  const [review, setReview] = useState(false);
  const [skips, setSkips] = useState<string[]>([]);
  const [youthDetail, setYouthDetail] = useState<CommunitySubmission | null>(null);
  useEffect(() => {
    let current = true;
    setLoadError(''); setResult(null); setYouthDetail(null);
    listCommunityReporterQueue({ status: view, page, limit: pageSize }).then(next => {
      if (!current) return;
      setResult(next); setBlocked(false);
    }).catch(error => { if (current) setLoadError(reporterActionError(error)); });
    return () => { current = false; };
  }, [view, page, version]);

  const rows = (result?.items ?? []).filter(s => {
    if (!s || !objectId(s.id) || s.isDeleted || s.withdrawnAt) return false;
    if (view === 'rejected' ? !/^reject(ed)?$|^denied$/i.test(s.status) : !reviewable(s.status)) return false;
    if (source && source !== (youth(s) ? 'Youth Pulse' : 'Community Reporter')) return false;
    if (priority && s.priority !== priority) return false;
    if (riskFilter === 'Flagged' ? !s.flags?.length : riskFilter && riskFilter !== risk(s)) return false;
    return !picks || s.aiHighlighted || (typeof s.aiTrendingScore === 'number' && s.aiTrendingScore > 0);
  });
  const current = rows.find(s => !skips.includes(s.id));
  const disabled = busy || blocked || !result || !!loadError;
  async function decide(s: CommunitySubmission, decision: 'approve' | 'reject') {
    if (disabled || inFlight.current || !ordinary(s) || !reviewable(s.status) || s.isDeleted || s.withdrawnAt) return;
    const reason = decision === 'reject' ? window.prompt('Internal rejection reason (optional). This is not reporter feedback.', '') : undefined;
    if (reason === null) return;
    inFlight.current = true; setBusy(true); setMessage(''); setLinked(null);
    try {
      const receipt = await decideSubmission(s, decision, reason);
      setLinked(receipt.articleId);
      setMessage(decision === 'reject' ? 'Rejected. The submission has not been moved to trash.'
        : receipt.created ? 'Approved. One CMS draft was created; nothing was published.' : 'Approved. The existing CMS article was reused without editing it.');
      setResult(null); reload(n => n + 1);
    } catch (error) {
      setBlocked(true); setMessage(reporterActionError(error));
      if (error instanceof EditorialScopeError || [401, 403].includes((error as { response?: { status?: number } })?.response?.status ?? 0)) { setResult(null); setYouthDetail(null); }
    } finally { inFlight.current = false; setBusy(false); }
  }
  function decisions(s: CommunitySubmission) {
    return ordinary(s) && reviewable(s.status) && view === 'pending' ? <>
      <button className={button} disabled={disabled} onClick={() => void decide(s, 'approve')}>Approve</button>
      <button className={button} disabled={disabled} onClick={() => void decide(s, 'reject')}>Reject</button>
    </> : null;
  }
  function chooseView(next: typeof view) {
    setView(next); setResult(null); setPage(1); setSkips([]); setReview(false); setMessage(''); setLinked(null);
  }
  return <section className="space-y-4">
    <h1 className="text-2xl font-bold">Community Reporter Queue</h1>
    <div className="flex flex-wrap gap-2">
      <button className={button} disabled={busy || view === 'pending'} onClick={() => chooseView('pending')}>Pending Review</button>
      <button className={button} disabled={busy || view === 'rejected'} onClick={() => chooseView('rejected')}>Rejected</button>
      <Link className={button} to="/admin/community/my-stories">Story Desk / Trash</Link>
      {reporterCanManage(user?.role) && <Link className={button} to="/community/reporter-contacts">Reporter Contact Directory</Link>}
      <button className={button} disabled={busy} onClick={() => { setResult(null); reload(n => n + 1); }}>Refresh queue</button>
    </div>
    <div className="flex flex-wrap gap-3 text-sm">
      <label>Priority <select value={priority} onChange={e => setPriority(e.target.value)}><option value="">All</option>{['FOUNDER_REVIEW','EDITOR_REVIEW','LOW_PRIORITY'].map(v => <option key={v}>{v}</option>)}</select></label>
      <label>Advisory AI risk <select value={riskFilter} onChange={e => setRiskFilter(e.target.value)}><option value="">All</option>{['Low','Medium','High','Flagged','Not reviewed'].map(v => <option key={v}>{v}</option>)}</select></label>
      <label>Source <select value={source} onChange={e => setSource(e.target.value)}><option value="">All</option><option>Community Reporter</option><option>Youth Pulse</option></select></label>
      <label><input type="checkbox" checked={picks} onChange={e => setPicks(e.target.checked)} /> AI Picks only</label>
      {view === 'pending' && <button className={button} onClick={() => { setReview(!review); setSkips([]); }}>{review ? 'Exit review mode' : 'Start review mode'}</button>}
    </div>
    {loadError && <p role="alert">{loadError}</p>}
    {message && <p role={blocked ? 'alert' : 'status'}>{message} {linked && (cms.canManageNews || cms.canReadOwnDrafts) &&
      <Link className="underline" to={cms.canManageNews ? `/admin/articles/${linked}/edit` : `/draft-desk/${linked}`}>Open linked CMS article</Link>}</p>}
    {review && current && <div className="rounded border p-3 space-y-2">
      <h2 className="font-semibold">{current.headline}</h2>
      <p className="whitespace-pre-wrap">{current.story || current.body}</p>
      <div className="flex gap-2">{decisions(current)}<button className={button} disabled={busy} onClick={() => setSkips(ids => [...ids, current.id])}>Skip</button></div>
    </div>}
    {youthDetail && <div className="rounded border p-3"><h2>{youthDetail.headline}</h2><p>{youthDetail.story}</p>
      <p>Dedicated Youth intake has a separate handoff. The Community approval guarantee does not apply; no CMS action is available here.</p>
      <button className={button} onClick={() => setYouthDetail(null)}>Close</button></div>}
    {!result && !loadError && <p>Loading queue…</p>}
    {result && <><p className="text-sm">{rows.length} visible on this page. Filters apply to the loaded page, not lifetime intake.</p>
      <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr>
        {['Headline','Reporter / source','Location','Category','Priority','AI review','Review status','Created','Actions'].map(t => <th className="p-2" key={t}>{t}</th>)}
      </tr></thead><tbody>{rows.map(s => <tr key={`${s.sourceType}:${s.id}`} className="border-t">
        <td className="p-2">{s.headline}</td><td>{s.reporterName || 'Name unavailable'}<br />{youth(s) ? 'Youth Pulse' : s.rawSourceType === 'journalist' ? 'Self-declared professional journalist' : 'Community Reporter'}
          {s.reporterVerificationLevel && <div>Verification at submission: {s.reporterVerificationLevel}</div>}
          {ordinary(s) && objectId(s.reporterId) && reporterCanManage(user?.role) &&
            <Link className="underline" to={`/community/reporter-contacts?contactId=${s.reporterId}`}>View directory contact</Link>}</td>
        <td>{formatLocation(s.locationObj || s.location)}</td><td>{s.category}</td><td>{s.priority}</td>
        <td>{risk(s)} {s.flags?.join(', ')} {s.aiHighlighted && 'AI Pick'} {s.ptiComplianceStatus && `PTI: ${s.ptiComplianceStatus}`}</td><td>{s.status}</td><td>{s.createdAt && new Date(s.createdAt).toLocaleString()}</td>
        <td><div className="flex flex-wrap gap-2">{ordinary(s) ? <Link className={button} to={`/admin/community-reporter/${s.id}`}>View</Link>
          : dedicatedYouth(s) ? <button className={button} onClick={() => setYouthDetail(s)}>View Youth submission</button> : 'Unknown source'}
          {decisions(s)}</div></td>
      </tr>)}</tbody></table></div>
      {!rows.length && <p>No matching reviewable records on this page.</p>}
      <div className="flex gap-3 items-center"><button className={button} disabled={busy || page <= 1} onClick={() => { setResult(null); setPage(page - 1); setSkips([]); }}>Previous</button>
        Page {page}<button className={button} disabled={busy || result.items.length < pageSize || page * pageSize >= result.total} onClick={() => { setResult(null); setPage(page + 1); setSkips([]); }}>Next</button></div>
    </>}
    {reporterIsFounder(user?.role) && <p className="text-xs text-slate-600">Bulk low-priority cleanup is unavailable: no confirmed cleanup contract. Use the reviewed Story Desk trash workflow.</p>}
  </section>;
}
