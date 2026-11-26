import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import ConfirmModal from '@/components/ui/ConfirmModal';
import {
  correctDirectoryMailbox, getDirectoryProfile, patchDirectoryProfile, profileFields, reassignDirectoryStories,
  updateReporterContactNotes, type DirectoryProfile, type ProfileEdits,
} from '@/lib/api/reporterDirectory';
import { setDirectoryVerification, setReporterStanding } from '@/lib/api/communityAdmin';
import {
  mailbox, objectId, record, standingLabel, standings, typeLabel, verificationLabel, type ReporterStanding,
} from '@/lib/communityReporter/directoryContract';
import { reporterActionError } from '@/lib/communityReporter/phase5Contract';
import { DirectoryStories } from './ReporterStoriesDrawer';
import {
  button, DirectoryGate, DirectoryPanel, directoryKey, field, privateQuery, useDirectoryOperation,
  type DirectoryOutcome, type DirectoryScope,
} from './ReporterDirectoryControls';

type ProfileTab = 'Overview' | 'Contact' | 'Stories' | 'Private notes' | 'Standing' | 'Verification' | 'Reassign stories';
type Confirmation = { title: string; description: string; save: () => Promise<DirectoryOutcome> };
const fieldLabels = { name: 'Name', phone: 'Phone', city: 'City / town / village', district: 'District', state: 'State', country: 'Country', area: 'Local area', primaryBeat: 'Primary beat' };

export default function ReporterProfileDrawer({ open, contactId, onClose }: {
  open: boolean; contactId: string | null; onClose: () => void;
}) {
  if (!open) return null;
  return <DirectoryGate>{scope => <DirectoryPanel title="Directory profile" close={onClose}>
    {objectId(contactId) ? <Profile key={contactId} id={contactId} scope={scope} /> :
      <p>No persisted directory contact ID. A submission, email or contributor key cannot identify this profile.</p>}
  </DirectoryPanel>}</DirectoryGate>;
}

function Profile({ id, scope }: { id: string; scope: DirectoryScope }) {
  const qc = useQueryClient();
  const base = directoryKey(scope);
  const key = [...base, 'profile', id];
  const action = useDirectoryOperation();
  const query = useQuery({ ...privateQuery, queryKey: key, enabled: !action.denied, queryFn: () => getDirectoryProfile(id, scope.role) });
  const [tab, setTab] = useState<ProfileTab>('Overview');
  const [edits, setEdits] = useState<ProfileEdits>({});
  const [email, setEmail] = useState('');
  const [mailboxRefused, setMailboxRefused] = useState(false);
  const [note, setNote] = useState<string>();
  const [standing, setStanding] = useState<ReporterStanding | ''>('');
  const [destination, setDestination] = useState('');
  const [checkedId, setCheckedId] = useState('');
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const target = useQuery({
    ...privateQuery, queryKey: [...base, 'profile', checkedId],
    queryFn: () => getDirectoryProfile(checkedId, scope.role),
    enabled: tab === 'Reassign stories' && !action.denied && !query.isError && !!query.data && objectId(checkedId) && checkedId !== id,
  });

  if (action.denied) return <p role="alert">{action.message}</p>;
  if (query.isError) return <p role="alert">{reporterActionError(query.error)}</p>;
  if (!query.data) return <p>Loading profile…</p>;
  const profile = query.data;
  const row = profile.row;
  const busy = action.disabled || query.isFetching;
  const refreshSummaries = () => {
    void qc.invalidateQueries({ queryKey: [...base, 'list'] });
    void qc.invalidateQueries({ queryKey: [...base, 'applications'] });
  };
  function saved(updated: DirectoryProfile) {
    qc.setQueryData(key, updated);
    refreshSummaries();
  }
  async function reload() {
    const result = await query.refetch();
    if (!result.isSuccess) return;
    setEdits({}); setNote(undefined); setEmail(''); setStanding(''); setCheckedId(''); setDestination('');
    action.reviewed();
    refreshSummaries();
  }

  const historyMessage = mailboxRefused ? 'The server refused a staff correction. Use the verified reporter email-change flow or separate identity review.'
    : profile.mailboxEvidence === 'established'
      ? 'Established account: a portal login is recorded. Only the reporter’s verified email-change flow may change the mailbox.'
      : profile.mailboxEvidence === 'ambiguous'
        ? 'Mailbox history is ambiguous or a change is pending. Staff correction is unavailable; do not infer ownership.'
        : 'No portal login is recorded here. This is not proof of never signing in. Only the server can confirm that a directory-only correction is eligible.';

  return <div className="space-y-4">
    <header>
      <h3 className="text-lg font-semibold">{row.name ?? 'Name unavailable'}</h3>
      <p className="text-xs text-slate-600">Directory contact ID: <code>{row.id}</code></p>
    </header>
    <nav aria-label="Profile sections" className="flex flex-wrap gap-1">
      {(['Overview', 'Contact', 'Stories', 'Private notes', 'Verification', 'Standing', 'Reassign stories'] as const).map(t =>
        <button type="button" key={t} className={button} aria-pressed={tab === t} disabled={action.pending} onClick={() => setTab(t)}>{t}</button>)}
    </nav>
    {action.message && <p role={action.needsReview ? 'alert' : 'status'} className="rounded border p-3 text-sm">{action.message}</p>}
    <button type="button" className={button} disabled={action.pending || query.isFetching} onClick={() => void reload()}>Refresh profile</button>

    {tab === 'Overview' && <section className="space-y-3">
      <p>Recorded type (may be self-declared): {typeLabel(row.reporterType)}. Directory verification: {verificationLabel(row.verificationLevel, row.reporterType)}. Reported standing: {standingLabel(row.status)}.</p>
      <p>{historyMessage}</p>
      <p>Directory visibility: {row.directoryStatus === 'active' ? 'Listed' : row.directoryStatus === 'removed' ? 'Removed' : 'Unavailable'}</p>
      <dl className="grid grid-cols-2 gap-2">
        {([['Directory story matches', row.totalStories], ['Approved', row.approvedStories], ['Pending', row.pendingStories],
          ['Rejected', row.rejectedStories], ['Withdrawn', row.withdrawnStories], ['Verified public stories', row.publishedStories]] as const)
          .map(([label, value]) => <div key={label}><dt>{label}</dt><dd className="font-semibold">{value ?? 'Unavailable'}</dd></div>)}
      </dl>
      <p className="text-sm text-slate-600">Approved and verified public stories may overlap. Directory attribution is not private portal ownership.</p>
      <p>Coverage (directory record): {[profile.coverageScope, row.primaryBeat, row.area, row.city, row.district, row.state, row.country].filter(Boolean).join(' · ') || 'Unavailable'}</p>
      <p>Organization / position: {[profile.organization, profile.position].filter(Boolean).join(' · ') || 'Unavailable'}</p>
      <p>Coverage languages: {profile.languages.join(', ') || 'Unavailable'}</p>
    </section>}

    {tab === 'Contact' && <section className="space-y-4">
      <form className="space-y-2" onSubmit={e => {
        e.preventDefault();
        if (busy) return;
        void action.run(async () => {
          saved(await patchDirectoryProfile(profile, edits, scope.role));
          setEdits({});
          return { message: 'Directory profile changes confirmed. Login mailbox and standing were not edited.' };
        });
      }}>
        <h4 className="font-semibold">Directory profile details</h4>
        <div className="grid grid-cols-2 gap-2">{profileFields.map(f => <label key={f} className="text-sm">{fieldLabels[f]}
          <input className={field} value={edits[f] ?? row[f] ?? ''} disabled={busy}
            onChange={e => setEdits({ ...edits, [f]: e.target.value })} />
        </label>)}</div>
        <p>WhatsApp (directory record): {profile.whatsapp ?? 'Unavailable'}</p>
        <button type="submit" className={button} disabled={busy || !profileFields.some(f => edits[f] !== undefined && edits[f]?.trim() !== (row[f] ?? ''))}>Save profile changes</button>
      </form>
      <div className="space-y-2 border-t pt-3">
        <h4 className="font-semibold">Login mailbox correction</h4>
        <p>Current directory email: {row.email ?? 'Unavailable'}. Mailbox verification is not supplied by this profile.</p>
        <p>{historyMessage}</p>
        {profile.mailboxEvidence === 'server-check-required' && !mailboxRefused && <>
          <label className="block text-sm">Corrected directory email
            <input type="email" autoComplete="off" className={field} disabled={busy} value={email} onChange={e => setEmail(e.target.value)} />
          </label>
          <button className={button} disabled={busy || !mailbox(email) || mailbox(email) === mailbox(row.email)} onClick={() => {
            setConfirmation({
              title: 'Request directory mailbox correction?',
              description: `Change ${row.email} to ${mailbox(email)} only if the server confirms this contact never signed in and has no conflicting account evidence. This does not merge accounts or transfer stories.`,
              save: async () => {
                try {
                  saved(await correctDirectoryMailbox(profile, email, scope.role)); setEmail('');
                  return { message: 'Mailbox corrected. The server confirmed never-signed-in eligibility for this change. Old challenges are invalid; no account or private story was transferred.' };
                } catch (error) {
                  const response = record(record(error).response);
                  if (response.status === 409 && record(response.data).code === 'VERIFIED_EMAIL_CHANGE_REQUIRED') setMailboxRefused(true);
                  throw error;
                }
              },
            });
          }}>Review mailbox correction</button>
        </>}
      </div>
    </section>}

    {tab === 'Stories' && <DirectoryStories id={id} scope={scope} />}
    {tab === 'Private notes' && <section className="space-y-2">
      <label className="block">Internal directory notes (staff only)
        <textarea className={field} rows={5} disabled={busy} value={note ?? profile.notes ?? ''} onChange={e => setNote(e.target.value)} />
      </label>
      <p className="text-sm">These notes are not contributor feedback. Saving does not send a message.</p>
      <button className={button} disabled={busy || note === undefined || note.trim() === (profile.notes ?? '')} onClick={() => {
        if (note === undefined) return;
        void action.run(async () => {
          saved(await updateReporterContactNotes(id, note, scope.role)); setNote(undefined);
          return { message: 'Private directory note saved.' };
        });
      }}>Save private note</button>
      <details className="border-t py-2">
        <summary>Recent staff tasks and activity</summary>
        <h4 className="mt-2 font-semibold">Tasks returned by the server</h4>
        {profile.tasks === null ? <p>Tasks unavailable.</p> : profile.tasks.length === 0 ? <p>No recent tasks.</p> :
          <ul>{profile.tasks.map((task, i) => <li key={i}>{task.title ?? 'Title unavailable'} · {task.status ?? 'Status unavailable'}</li>)}</ul>}
        <h4 className="mt-2 font-semibold">Internal activity returned by the server</h4>
        {profile.activity === null ? <p>Activity unavailable.</p> : profile.activity.length === 0 ? <p>No recent activity.</p> :
          <ul>{profile.activity.map((event, i) => <li key={i}>{event.at && new Date(event.at).toLocaleString()} {event.message ?? 'Details unavailable'}</li>)}</ul>}
      </details>
    </section>}
    {tab === 'Verification' && <section className="space-y-3">
      <h4 className="font-semibold">Directory verification: {verificationLabel(row.verificationLevel, row.reporterType)}</h4>
      <p>Classification is {typeLabel(row.reporterType)}. A verified mailbox, a portal login, an employer name or an approved story is not a professional verification.</p>
      {row.verificationLevel && row.reporterType ? <div className="flex flex-wrap gap-2">
        {(['pending', 'verified', 'revoked'] as const).filter(next => next !== row.verificationLevel).map(next =>
          <button key={next} className={button} disabled={busy} onClick={() => {
            const type = row.reporterType, previous = row.verificationLevel;
            if (!type || !previous) return;
            setConfirmation({
              title: `Change directory verification to ${next}?`,
              description: `Update verification only for ${row.name ?? 'contact'} (${id}). Classification and account standing are unchanged. This does not reactivate, suspend or revoke a reporter session.`,
              save: async () => {
                const message = await setDirectoryVerification(id, type, previous, next, scope.role);
                refreshSummaries();
                const refreshed = await query.refetch();
                const review = !refreshed.isSuccess || refreshed.data?.row.verificationLevel !== next;
                return { message: review ? `${message} Refresh and review the current profile before another change.` : message, review };
              },
            });
          }}>{next === 'revoked' ? 'Revoke verification' : `Mark ${next}`}</button>)}
      </div> : <p>No recognized type or verification level was supplied. No verification action is available.</p>}
    </section>}
    {tab === 'Standing' && <section className="space-y-3">
      <h4 className="font-semibold">Account standing: {standingLabel(row.status)}</h4>
      <p>Standing is separate from directory visibility and professional verification. A change invalidates credentials of prior valid generations.
        Watchlist does not block portal sign-in by itself. Suspension and ban do.</p>
      {row.status ? <>
        <label className="block">New standing
          <select className={field} value={standing} disabled={busy} onChange={e => setStanding(e.target.value as ReporterStanding | '')}>
            <option value="">Choose a change</option>
            {standings.filter(s => s !== row.status).map(s => <option key={s} value={s}>{s === 'active' ? 'Set active (reactivate standing)' : standingLabel(s)}</option>)}
          </select>
        </label>
        <button className={button} disabled={busy || !standing} onClick={() => {
          const previous = row.status;
          const next = standing;
          if (!next || !previous) return;
          setConfirmation({
            title: `Set standing to ${standingLabel(next)}?`,
            description: `Apply this change to ${row.name ?? 'the selected directory contact'} (${id}). Earlier credentials cannot be restored by reactivation. A new login is required if the account is otherwise eligible.`,
            save: async () => {
              const receipt = await setReporterStanding(id, previous, next, profile.generation, scope.role);
              setStanding('');
              refreshSummaries();
              const refreshed = await query.refetch();
              const effect = receipt.generationAdvanced
                ? 'Prior-generation credentials are invalid. Reactivation does not restore sessions; fresh sign-in requires an otherwise eligible account.'
                : 'Session generation advancement was not confirmed. Do not assume sessions were revoked or access restored. Review the record.';
              const needsRefresh = !refreshed.isSuccess || refreshed.data?.row.status !== next;
              return {
                message: `Standing set to ${standingLabel(receipt.standing)}. ${effect}${receipt.portalDisabled ? ' Portal sign-in is disabled.' : ''}${needsRefresh ? ' Refresh and review the current profile.' : ''}`,
                review: !receipt.generationAdvanced || needsRefresh,
              };
            },
          });
        }}>Review standing change</button>
      </> : <p>No recognized standing was supplied. No standing action is available.</p>}
    </section>}
    {tab === 'Reassign stories' && <section className="space-y-3">
      <h4 className="font-semibold">Directory-only reassignment</h4>
      <p>Move directory attribution from this contact to another persisted contact. The server moves direct assignments and may match unassigned legacy submissions by the source email.
        It does not merge accounts, change original authorship, transfer private portal access, or republish anything.</p>
      <label className="block">Destination directory contact ID
        <input className={field} value={destination} autoComplete="off" disabled={busy}
          onChange={e => { setDestination(e.target.value.trim().toLowerCase()); setCheckedId(''); }} />
      </label>
      <button className={button} disabled={busy || !objectId(destination) || destination === id || target.isFetching} onClick={() => setCheckedId(destination)}>Check destination</button>
      {checkedId && target.isError && <p role="alert">{reporterActionError(target.error)}</p>}
      {checkedId && !target.isError && target.data && target.data.row.id === destination && <>
        <p>Destination: {target.data.row.name ?? 'Name unavailable'} · <code>{destination}</code></p>
        <button className={button} disabled={busy || target.isFetching} onClick={() => setConfirmation({
          title: 'Reassign directory story matches?',
          description: `From ${row.name ?? 'contact'} (${id}) to ${target.data.row.name ?? 'contact'} (${destination}). Only directory attribution changes. No private account entitlement is granted.`,
          save: async () => {
            const result = await reassignDirectoryStories(id, destination, scope.role);
            setCheckedId(''); setDestination('');
            refreshSummaries();
            void qc.invalidateQueries({ queryKey: [...base, 'stories'] });
            void qc.invalidateQueries({ queryKey: [...base, 'profile'] });
            return { message: `Directory reassignment confirmed: ${result.direct} direct assignments; ${result.emailMatches} previously unassigned email matches. Private ownership was not transferred.` };
          },
        })}>Review reassignment</button>
      </>}
    </section>}
    <ConfirmModal open={!!confirmation} title={confirmation?.title ?? ''} description={confirmation?.description}
      confirmLabel="Confirm change" confirmDisabled={busy} onCancel={() => setConfirmation(undefined)}
      onConfirm={() => { if (confirmation && !busy) { setConfirmation(undefined); void action.run(confirmation.save); } }} />
  </div>;
}
