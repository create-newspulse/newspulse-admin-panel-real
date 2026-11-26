const reviewLabels: Record<string, string> = {
  SUBMITTED: 'Submitted', UNDER_REVIEW: 'Under review',
  NEEDS_REVISION: 'Needs revision', APPROVED: 'Approved', REJECTED: 'Rejected',
  WITHDRAWN: 'Withdrawn', ARCHIVED: 'Archived', DELETED: 'Deleted',
};

export default function StoryStatusPill({ status }: { status: string }) {
  const color = status === 'APPROVED' ? 'bg-emerald-100 text-emerald-700'
    : status === 'REJECTED' || status === 'DELETED' ? 'bg-red-100 text-red-700' : 'bg-slate-100 text-slate-700';
  return <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${color}`}>
    {reviewLabels[status] ?? 'Unknown review state'}
  </span>;
}
