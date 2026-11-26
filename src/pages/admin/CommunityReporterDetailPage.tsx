import { useEffect, useRef, useState } from 'react';
import { useParams, useNavigate, useLocation, useSearchParams } from 'react-router-dom';
import { appendPrivateProfileNote, decideSubmission, feedbackEligible, fetchCommunitySubmissionById, objectId, releaseReporterFeedback, reviewable } from '@/api/adminCommunityReporterApi';
import { CommunitySubmission } from '@/types/CommunitySubmission';
import { useAuth } from '@/context/AuthContext';
import { useEditorialAccess } from '@/hooks/useEditorialAccess';
import { reporterActionError, reporterIsFounder } from '@/lib/communityReporter/phase5Contract';
import { useNotify } from '@/components/ui/toast-bridge';
import { formatLocation } from '@/lib/communityReporterUtils';
import { EditorialScopeError } from '@/lib/communityReporter/editorialScope';


export default function CommunityReporterDetailPage() {
  const { id } = useParams<{ id: string }>();
  return <ReporterDetail key={id} id={id} />;
}

function ReporterDetail({ id }: { id?: string }) {
  const { user } = useAuth();
  const cms = useEditorialAccess();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const fromReporterStoriesKey: string | undefined = (location.state as any)?.reporterKey;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string|null>(null);
  const [submission, setSubmission] = useState<CommunitySubmission | null>(null);
  const [actionLoading, setActionLoading] = useState(false);
  const [version, reload] = useState(0);
  const [blocked, setBlocked] = useState(false);
  const [showContact, setShowContact] = useState(false);
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [feedback, setFeedback] = useState('');
  const [confirmedArticle, setConfirmedArticle] = useState<string | null>(null);
  const inFlight = useRef(false);
  const notify = useNotify();

  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (!objectId(id)) return;
      setLoading(true); setError(null); setSubmission(null); setConfirmedArticle(null); setShowContact(false);
      try {
        const s = await fetchCommunitySubmissionById(String(id));
        if (cancelled) return;
        setSubmission(s); setBlocked(false); setFeedback('');
      } catch (e:any) {
        if (cancelled) return;
        setError(reporterActionError(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => { cancelled = true; };
  }, [id, version]);

  async function handleDecision(decision: 'approve' | 'reject') {
    if (!submission || !objectId(id) || blocked || inFlight.current || submission.isDeleted || submission.withdrawnAt) return;
    inFlight.current = true;
    setActionLoading(true); setError(null);
    try {
      const receipt = await decideSubmission(submission, decision, reason);
      setSubmission(receipt.story); setConfirmedArticle(receipt.articleId); setReason('');
      notify.ok(decision === 'reject' ? 'Rejected; not trashed.' : receipt.created ? 'CMS draft created. Nothing was published.' : 'Existing CMS article linked without changes.');
    } catch (e) {
      handleFailure(e);
    } finally {
      inFlight.current = false; setActionLoading(false);
    }
  }

  function handleFailure(e: unknown) {
    setBlocked(true); setConfirmedArticle(null); setError(reporterActionError(e));
    const status = (e as { response?: { status?: number } })?.response?.status;
    if (e instanceof EditorialScopeError || status === 401 || status === 403) { setSubmission(null); setFeedback(''); setReason(''); setNote(''); }
  }

  async function sendFeedback(clear: boolean) {
    if (!submission || !reporterIsFounder(user?.role) || !feedbackEligible(submission) || blocked || inFlight.current) return;
    if (!window.confirm(clear ? 'Clear the reporter-visible feedback?' : 'Release this text to the reporter? No internal notes will be included.')) return;
    inFlight.current = true; setActionLoading(true);
    const text = clear ? null : feedback.trim();
    try {
      await releaseReporterFeedback(user?.role, submission, text);
      setSubmission({ ...submission, reporterFeedback: text }); setFeedback('');
      notify.ok(clear ? 'Reporter-visible feedback cleared.' : 'Reporter-visible feedback released.');
    } catch (e) { handleFailure(e); } finally { inFlight.current = false; setActionLoading(false); }
  }

  async function saveNote() {
    if (!submission || !objectId(submission.reporterProfileId) || blocked || inFlight.current) return;
    inFlight.current = true; setActionLoading(true);
    try {
      await appendPrivateProfileNote(submission, note);
      setNote(''); notify.ok('Private note added to the linked staff profile.');
    } catch (e) { handleFailure(e); } finally { inFlight.current = false; setActionLoading(false); }
  }

  function goBack() {
    // Prefer explicit return to My Stories when routed from that page
    const from = searchParams.get('from');
    if (from === 'my-stories') {
      navigate('/community/my-stories');
      return;
    }
    // Prefer returning to Reporter Stories listing if context is available
    if (objectId(fromReporterStoriesKey)) {
      navigate('/community/reporter-stories', { state: { reporterKey: fromReporterStoriesKey } });
      return;
    }
    navigate('/admin/community-reporter');
  }

  if (!objectId(id)) return <div className="max-w-xl"><p className="text-red-600 mb-4">Invalid submission ID.</p><button onClick={goBack} className="px-3 py-1 rounded bg-slate-600 text-white">Back</button></div>;
  if (loading) return <div>Loading...</div>;
  if (error && !submission) return <div className="max-w-xl"><p className="text-red-600 mb-4">{error}</p><button onClick={goBack} className="px-3 py-1 rounded bg-slate-600 text-white">Back</button></div>;
  if (!submission) return null;

  function getReporterDisplayName(s: CommunitySubmission): string {
    const preferred = String(((s as any).reporterName || s.userName || s.name || s.contactName || '')).trim();
    const looksLikeId = /^[a-f0-9]{24}$/i.test(preferred) || /^\d{10,}$/i.test(preferred);
    if (preferred && !looksLikeId) return preferred;
    return '—';
  }

  function deriveLocationParts(s: CommunitySubmission): { city: string; state: string; country: string; district: string } {
    let city = String(s.city || '').trim();
    let state = String(s.state || '').trim();
    let country = String(s.country || '').trim();
    let district = String(s.district || '').trim();

    const loc: any = (s as any).location;
    if (loc && typeof loc === 'object' && !Array.isArray(loc)) {
      city = city || String(loc.city ?? loc.town ?? loc.locality ?? loc.village ?? loc.place ?? loc.district ?? loc.area ?? '').trim();
      district = district || String(loc.district ?? loc.area ?? '').trim();
      state = state || String(loc.state ?? loc.region ?? loc.province ?? '').trim();
      country = country || String(loc.country ?? loc.nation ?? '').trim();
      return { city, state, country, district };
    }

    if (typeof loc === 'string') {
      const parts = loc.split(',').map(p => p.trim()).filter(Boolean);
      if (!city && parts[0]) city = parts[0];
      if (!state && parts[1]) state = parts[1];
      if (!country && parts[2]) country = parts[2];
    }

    return { city, state, country, district };
  }

  const reporterDisplayName = getReporterDisplayName(submission);
  const derivedLoc = deriveLocationParts(submission);
  const contactEmail = String(((submission as any).contactEmail || submission.email || '')).trim();
  const contactPhone = String(((submission as any).contactPhone || (submission as any).phone || (submission as any).whatsapp || '')).trim();

  return (
    <div className="max-w-5xl">
      <button onClick={goBack} className="mb-4 px-3 py-1 rounded bg-slate-600 text-white">← Back to Reporter stories</button>
      <h1 className="text-2xl font-bold mb-2">{submission.headline || 'Untitled Submission'}</h1>
      {error && <div className="mb-3 text-sm bg-red-100 text-red-700 px-3 py-2 rounded border border-red-200">{error}</div>}
      <div className="border rounded bg-white p-3 mb-6">
        <h3 className="text-sm font-semibold mb-3">Submission Details</h3>
        <p className="mb-2 text-sm text-slate-600">A reporter’s ethics declaration is not independent verification of the facts.</p>
        <div className="space-y-2 text-sm">
          <div><span className="font-semibold">User:</span> {reporterDisplayName}</div>
          <div><span className="font-semibold">Location:</span> {(() => {
            const preferred = formatLocation((submission as any).location);
            if (preferred !== '-') return preferred;
            return formatLocation({ city: derivedLoc.city, district: derivedLoc.district, state: derivedLoc.state, country: derivedLoc.country });
          })()}</div>
          <div><span className="font-semibold">Category:</span> {submission.category || '—'}</div>
          <div><span className="font-semibold">Status:</span> {submission.status || '—'}</div>
          <div><span className="font-semibold">Created:</span> {submission.createdAt ? new Date(submission.createdAt).toLocaleString() : '—'}</div>
        </div>
        <div className="mt-3 space-y-3">
          <div>
            <label className="block text-xs text-slate-600 mb-1">Headline</label>
            <input value={submission.headline ?? ''} readOnly className="w-full border rounded px-2 py-1 text-sm" />
          </div>
          <div>
            <label className="block text-xs text-slate-600 mb-1">Body</label>
            <textarea value={submission.body ?? ''} readOnly rows={10} className="w-full border rounded px-2 py-1 text-sm" />
          </div>
        </div>
      </div>

      {/* Location & Contact (internal only) */}
      <div className="border rounded bg-white p-3 mb-6">
        <h3 className="text-sm font-semibold mb-3">Location & Contact (Internal)</h3>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div>
            <div className="font-semibold">City / Town</div>
            <div className="mt-1">{derivedLoc.city || '—'}</div>
          </div>
          <div>
            <div className="font-semibold">State / Region</div>
            <div className="mt-1">{derivedLoc.state || '—'}</div>
          </div>
          <div>
            <div className="font-semibold">Country</div>
            <div className="mt-1">{derivedLoc.country || '—'}</div>
          </div>
          <div>
            <div className="font-semibold">District / Area</div>
            <div className="mt-1">{derivedLoc.district || '—'}</div>
          </div>
        </div>
        <button className="mt-3 underline text-sm" onClick={() => setShowContact(!showContact)}>{showContact ? 'Hide' : 'Show'} private contact details</button>
        {showContact && <div className="mt-4 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div>
            <div className="font-semibold">Reporter Name</div>
            <div className="mt-1">{reporterDisplayName}</div>
          </div>
          <div>
            <div className="font-semibold">Email</div>
            <div className="mt-1">{contactEmail || '—'}</div>
          </div>
          <div>
            <div className="font-semibold">Phone / WhatsApp</div>
            <div className="mt-1">{contactPhone || '—'}</div>
          </div>
          <div>
            <div className="font-semibold">Preferred Method</div>
            <div className="mt-1">{submission.contactMethod || '—'}</div>
          </div>
        </div>}
        <div className="mt-4 flex flex-wrap gap-2 text-xs">
          {submission.contactOk ? (
            <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 border border-emerald-200">Consent: story follow-up</span>
          ) : (
            <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 border border-slate-200">No follow-up consent</span>
          )}
          {submission.futureContactOk ? (
            <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700 border border-indigo-200">Consent: future stories</span>
          ) : (
            <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 border border-slate-200">No future contact consent</span>
          )}
        </div>
        <p className="mt-3 text-[11px] text-slate-500">Internal only – do not publish contact details publicly.</p>
      </div>

      {/* AI Review Section */}
      <div className="border rounded bg-white p-3 mb-6">
        <h3 className="text-sm font-semibold mb-3">AI Review</h3>
        {(!('aiTitle' in (submission as any)) && !('aiHeadline' in (submission as any)) && !('aiBody' in (submission as any))) && (
          <div className="text-xs text-slate-500">AI review not available. Treat as manual review.</div>
        )}
        {(() => {
          const aiTitle = (submission as any).aiTitle ?? (submission as any).aiHeadline ?? '';
          const aiBody = (submission as any).aiBody ?? '';
          const riskScoreRaw = (submission as any).riskScore;
          const riskScore = typeof riskScoreRaw === 'number' ? Math.max(0, Math.min(100, riskScoreRaw)) : null;
          const flags: string[] = Array.isArray((submission as any).flags) ? (submission as any).flags : [];
          const policyNotes: string | null = (submission as any).policyNotes ?? null;

          const risk = (() => {
            if (riskScore === null || flags.includes('ai_error') || (riskScore === 0 && !aiTitle && !aiBody)) return { label: 'Not reviewed', className: 'bg-slate-100 text-slate-600 border border-slate-200' };
            if (riskScore <= 30) return { label: `Low (${riskScore})`, className: 'bg-green-100 text-green-700 border border-green-200' };
            if (riskScore <= 70) return { label: `Medium (${riskScore})`, className: 'bg-amber-100 text-amber-800 border border-amber-200' };
            return { label: `High (${riskScore})`, className: 'bg-red-100 text-red-700 border border-red-200' };
          })();

          const friendlyFlag = (f: string) => {
            switch (f) {
              case 'mentions_minor': return 'Mentions a minor';
              case 'strong_opinion': return 'Strong opinion / emotional tone';
              case 'privacy_risk': return 'Possible privacy risk';
              case 'ai_error': return 'AI error – manual review needed';
              default: return f.replaceAll('_', ' ');
            }
          };

          return (
            <div className="space-y-3">
              {aiTitle ? (
                <div>
                  <label className="block text-xs text-slate-600 mb-1">AI Suggested Headline</label>
                  <input value={aiTitle} readOnly className="w-full border rounded px-2 py-1 text-sm bg-emerald-50/40" />
                </div>
              ) : null}
              {aiBody ? (
                <div>
                  <label className="block text-xs text-slate-600 mb-1">AI Suggested Body</label>
                  <textarea value={aiBody} readOnly rows={8} className="w-full border rounded px-2 py-1 text-sm bg-emerald-50/40" />
                </div>
              ) : null}
              <div className="flex items-center gap-2 flex-wrap">
                <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] ${risk.className}`}>{risk.label}</span>
                {flags.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1">
                    {flags.map((f, i) => (
                      <span key={i} className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] bg-slate-100 text-slate-700 border border-slate-200">{friendlyFlag(f)}</span>
                    ))}
                  </div>
                )}
              </div>
              {policyNotes && (
                <p className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded p-2">{policyNotes}</p>
              )}
            </div>
          );
        })()}
      </div>
      <section className="space-y-2 rounded border p-3">
        <h2 className="font-semibold">Private editorial record</h2>
        {typeof submission.internalComment === 'string' && <p>Internal note: {submission.internalComment}</p>}
        {typeof submission.rejectReason === 'string' && <p>Internal rejection reason: {submission.rejectReason}</p>}
        {!submission.isDeleted && objectId(submission.reporterProfileId) && <div>
          <label>Private note for the linked staff profile
            <textarea className="block border w-full" value={note} onChange={e => setNote(e.target.value)} /></label>
          <button className="underline" disabled={!note.trim() || actionLoading || blocked} onClick={() => void saveNote()}>Add private profile note</button>
        </div>}
        {reviewable(submission.status) && <label>Internal rejection reason (optional; never released)
          <textarea value={reason} onChange={e => setReason(e.target.value)} className="block border w-full" /></label>}
      </section>
      {feedbackEligible(submission) && <section className="mt-4 space-y-2 rounded border p-3">
        <h2 className="font-semibold">Reporter-visible feedback</h2>
        <p>{typeof submission.reporterFeedback === 'string' && submission.reporterFeedback ? submission.reporterFeedback : 'No feedback released.'}</p>
        {reporterIsFounder(user?.role) && <>
          <label>New text for the reporter (separate from private notes)
            <textarea className="block w-full border" value={feedback} maxLength={2000} onChange={e => setFeedback(e.target.value)} /></label>
          <button className="underline" disabled={actionLoading || blocked || !feedback.trim()} onClick={() => void sendFeedback(false)}>Release feedback</button>
          {submission.reporterFeedback && <button className="ml-4 underline" disabled={actionLoading || blocked} onClick={() => void sendFeedback(true)}>Clear released feedback</button>}
        </>}
      </section>}
      {blocked && <button onClick={() => reload(n => n + 1)} className="underline">Refresh stored record</button>}
      {confirmedArticle && (cms.canManageNews || cms.canReadOwnDrafts) && <button className="underline" onClick={() => navigate(cms.canManageNews ? `/admin/articles/${confirmedArticle}/edit` : `/draft-desk/${confirmedArticle}`)}>Open linked CMS article</button>}
      <div className="mt-6 flex gap-3 flex-wrap">
        {!submission.isDeleted && !submission.withdrawnAt && (reviewable(submission.status) || (!confirmedArticle && /^(approved|published|published_final)$/i.test(submission.status))) && (
          <button
            disabled={actionLoading || blocked}
            onClick={()=> handleDecision('approve')}
            className="px-4 py-2 rounded bg-green-600 text-white disabled:opacity-60"
          >{reviewable(submission.status) ? 'Approve and link CMS draft' : 'Confirm editorial handoff'}</button>
        )}
        {!submission.isDeleted && !submission.withdrawnAt && reviewable(submission.status) && (
          <button
            disabled={actionLoading || blocked}
            onClick={()=> handleDecision('reject')}
            className="px-4 py-2 rounded bg-red-600 text-white disabled:opacity-60"
          >Reject</button>
        )}
      </div>
    </div>
  );
}