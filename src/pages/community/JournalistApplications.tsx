import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import ConfirmModal from '@/components/ui/ConfirmModal';
import ReporterProfileDrawer from '@/components/community/ReporterProfileDrawer';
import {
  button, DirectoryGate, directoryKey, Pagination, privateQuery, useDirectoryOperation, type DirectoryScope,
} from '@/components/community/ReporterDirectoryControls';
import { addReporterStrike, listJournalistApplications, rejectJournalist, verifyJournalist } from '@/lib/api/communityAdmin';
import { standingLabel, typeLabel, verificationLabel } from '@/lib/communityReporter/directoryContract';
import { reporterActionError } from '@/lib/communityReporter/phase5Contract';

export default function JournalistApplications() {
  return <DirectoryGate>{scope => <Applications scope={scope} />}</DirectoryGate>;
}

function Applications({ scope }: { scope: DirectoryScope }) {
  const qc = useQueryClient();
  const base = directoryKey(scope);
  const [page, setPage] = useState(1);
  const [profileId, setProfileId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ id: string; decision: 'verify' | 'reject' | 'strike' }>();
  const operation = useDirectoryOperation();
  const query = useQuery({ ...privateQuery, queryKey: [...base, 'applications', page], enabled: !operation.denied, queryFn: () => listJournalistApplications(page, scope.role) });
  if (operation.denied) return <p role="alert">{operation.message}</p>;
  const data = query.isError ? undefined : query.data;
  const target = data?.items.find(app => app.id === confirm?.id);
  const busy = operation.disabled || query.isFetching;
  const descriptions = {
    verify: 'Mark professional verification as verified. This does not reactivate standing, verify a login mailbox or confer private story ownership.',
    reject: 'Revoke professional verification. The contact remains classified as a journalist; rejection does not suspend the account or add a strike.',
    strike: 'Add one ethics strike. This does not change verification or standing.',
  };
  return <main className="mx-auto max-w-7xl space-y-4 px-6 py-5">
    <h1 className="text-3xl font-bold">Journalist Applications</h1>
    <p>Review current pending professional verifications. Recorded type and employer may be self-declared; neither a directory email nor a login proves professional qualifications.
      Verification records the staff decision, not an independently authenticated credential. This is not an application history or a count of registered accounts.</p>
    {operation.message && <p role={operation.needsReview ? 'alert' : 'status'}>{operation.message}</p>}
    <button className={button} disabled={operation.pending || query.isFetching} onClick={async () => {
      const result = await query.refetch();
      if (result.isSuccess) { setConfirm(undefined); operation.reviewed(); }
    }}>Refresh applications</button>
    {query.isError ? <p role="alert">{reporterActionError(query.error)}</p> : !data ? <p>Loading applications…</p> :
      <>
        <h2 className="text-lg font-semibold">Pending applications: {data.total}</h2>
        <div className="overflow-x-auto"><table className="w-full text-left text-sm">
          <thead><tr>{['Directory contact', 'Organization / role', 'Beats / location', 'Professional verification', 'Standing', 'Ethics strikes', 'Actions']
            .map(h => <th className="p-2" key={h}>{h}</th>)}</tr></thead>
          <tbody>{data.items.map(app => {
            const actionable = app.reporterType === 'journalist' && app.verificationLevel === 'pending' && !busy;
            return <tr key={app.id} className="border-t">
              <td className="p-2"><button className="text-blue-700 underline" onClick={() => setProfileId(app.id)}>{app.name || 'View directory profile'}</button></td>
              <td className="p-2">{[app.organization, app.position].filter(Boolean).join(' · ') || 'Unavailable'}</td>
              <td className="p-2">{app.beats.join(', ') || 'Unavailable'}<br />{[app.city, app.state, app.country].filter(Boolean).join(', ') || 'Unavailable'}</td>
              <td className="p-2">{typeLabel(app.reporterType)} · {verificationLabel(app.verificationLevel, app.reporterType)}</td>
              <td className="p-2">{standingLabel(app.status)}</td><td className="p-2">{app.ethicsStrikes ?? 'Unavailable'}</td>
              <td className="space-x-1 p-2">
                <button className={button} disabled={!actionable} onClick={() => setConfirm({ id: app.id, decision: 'verify' })}>Verify</button>
                <button className={button} disabled={!actionable} onClick={() => setConfirm({ id: app.id, decision: 'reject' })}>Reject verification</button>
                <button className={button} disabled={!actionable || app.ethicsStrikes === null} onClick={() => setConfirm({ id: app.id, decision: 'strike' })}>Add strike</button>
              </td>
            </tr>;
          })}</tbody>
        </table></div>
        {!data.items.length && <p>No pending applications on this page.</p>}
        <Pagination {...data} change={setPage} disabled={operation.pending} />
      </>}
    <ConfirmModal open={!!confirm && !!target} title={`${confirm?.decision === 'verify' ? 'Verify journalist' : confirm?.decision === 'reject' ? 'Reject verification' : 'Add ethics strike'}: ${target?.name ?? 'selected contact'}?`}
      description={confirm ? descriptions[confirm.decision] : undefined} confirmLabel="Confirm decision" confirmDisabled={busy}
      onCancel={() => setConfirm(undefined)} onConfirm={() => {
        if (!confirm || !target || busy || target.verificationLevel !== 'pending' || target.reporterType !== 'journalist') return;
        setConfirm(undefined);
        void operation.run(async () => {
          const message = confirm.decision === 'verify' ? await verifyJournalist(target.id, scope.role)
            : confirm.decision === 'reject' ? await rejectJournalist(target.id, scope.role)
            : await addReporterStrike(target.id, target.ethicsStrikes!, scope.role);
          void qc.invalidateQueries({ queryKey: base });
          return { message };
        });
      }} />
    {!query.isError && <ReporterProfileDrawer open={!!profileId} contactId={profileId} onClose={() => setProfileId(null)} />}
  </main>;
}
