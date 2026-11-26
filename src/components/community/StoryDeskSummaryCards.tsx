import type { StoryDeskRow, StoryPage } from '@/lib/communityReporter/api';

export default function StoryDeskSummaryCards({ result, loading, scope }: {
  result?: StoryPage<StoryDeskRow>; loading: boolean; scope: string;
}) {
  const missing = loading ? 'Loading…' : 'Unavailable';
  return <section aria-label="Applied Story Desk filters" className="grid gap-3 sm:grid-cols-3">
    {[
      ['Matching submission records (server total)', result?.total ?? missing],
      ['Records on this page', result?.items.length ?? missing],
      ['Applied scope', scope],
    ].map(([label, value]) => <div key={label} className="rounded-xl border bg-white p-4">
      <div className="text-xs text-slate-600">{label}</div>
      <div className="mt-1 font-semibold">{value}</div>
    </div>)}
  </section>;
}
