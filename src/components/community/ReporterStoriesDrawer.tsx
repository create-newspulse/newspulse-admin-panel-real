import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { listReporterStoriesForContact } from '@/lib/api/reporterDirectory';
import { objectId } from '@/lib/communityReporter/directoryContract';
import { reporterActionError } from '@/lib/communityReporter/phase5Contract';
import { DirectoryGate, DirectoryPanel, Pagination, directoryKey, privateQuery, type DirectoryScope } from './ReporterDirectoryControls';

function reviewLabel(raw: string | null) {
  switch (raw?.toLowerCase()) {
    case 'approved': case 'approved_final': case 'approved_founder': case 'approved_by_founder': case 'approved_by_admin':
    case 'approve': case 'app': return 'Approved';
    case 'reject': case 'rejected': case 'denied': return 'Rejected';
    case 'withdrawn': return 'Withdrawn';
    case 'new': case 'submit': case 'submitted': return 'Submitted';
    case 'pending': case 'pending_founder': case 'pending_founder_review': case 'under_review': case 'ai_reviewed': return 'In review';
    case 'revision_requested': case 'needs_revision': return 'Revision requested';
    case 'published': return 'Historical publication label (not verified here)';
    default: return 'Review state unavailable';
  }
}

export function DirectoryStories({ id, scope }: { id: string; scope: DirectoryScope }) {
  const [page, setPage] = useState(1);
  const query = useQuery({
    ...privateQuery, queryKey: [...directoryKey(scope), 'stories', id, page],
    queryFn: () => listReporterStoriesForContact(id, scope.role, page),
  });
  return <section className="space-y-3">
    <p className="text-sm text-slate-600">Only submitted stories appear here. Directory matches do not prove account ownership. Approval is not publication.
      {' '}<Link className="text-blue-700 underline" to="/community/my-stories">Open Story Desk for publication and lifecycle actions</Link>.
    </p>
    {query.isError ? <p role="alert">{reporterActionError(query.error)}</p> : !query.data ? <p>Loading stories…</p> :
      <>
        {!query.data.items.length && <p>No directory matches on this page.</p>}
        <ul className="divide-y">{query.data.items.map(story => <li key={story.id} className="py-2">
          <strong>{story.headline || 'Title unavailable'}</strong> · {reviewLabel(story.status)}
          {story.createdAt && <span className="ml-2 text-xs">{new Date(story.createdAt).toLocaleDateString()}</span>}
        </li>)}</ul>
        <Pagination {...query.data} change={setPage} />
      </>}
  </section>;
}

export default function ReporterStoriesDrawer({ open, contactId, onClose }: {
  open: boolean; contactId: string; onClose: () => void;
}) {
  if (!open) return null;
  return <DirectoryGate>{scope => <DirectoryPanel title="Directory story matches" close={onClose}>
    {objectId(contactId) ? <DirectoryStories key={contactId} id={contactId} scope={scope} /> : <p>Persisted contact ID required.</p>}
  </DirectoryPanel>}</DirectoryGate>;
}
