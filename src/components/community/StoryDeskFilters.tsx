import { useState } from 'react';
import { publicationLabels, type CommunityStoriesQuery, type DeskStatusFilter, type PublicationStatus } from '@/lib/communityReporter/api';

export type DeskFilters = {
  status: Exclude<DeskStatusFilter, 'deleted'> | '';
  publicationStatus: PublicationStatus | '';
  search: string; reporter: string; language: string; category: string; city: string; district: string; state: string;
  dateFrom: string; dateTo: string;
};
export const initialFilters: DeskFilters = {
  status: '', publicationStatus: '', search: '', reporter: '', language: '', category: '',
  city: '', district: '', state: '', dateFrom: '', dateTo: '',
};
type DatePreset = 'Today' | '7D' | 'This month' | 'This year' | 'All time' | 'Custom range';
const calendarDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export function presetRange(preset: Exclude<DatePreset, 'Custom range'>, now = new Date()) {
  if (preset === 'All time') return { dateFrom: '', dateTo: '' };
  const start = new Date(now);
  if (preset === '7D') start.setDate(start.getDate() - 6);
  if (preset === 'This month') start.setDate(1);
  if (preset === 'This year') start.setMonth(0, 1);
  return { dateFrom: calendarDate(start), dateTo: calendarDate(now) };
}

export function deskQuery(filters: DeskFilters, deleted: boolean, page: number): CommunityStoriesQuery {
  const query: CommunityStoriesQuery = { page, limit: 25 };
  if (deleted) query.status = 'deleted';
  else if (filters.status) query.status = filters.status;
  if (filters.publicationStatus) query.publicationStatus = filters.publicationStatus;
  for (const field of ['search', 'reporter', 'language', 'category', 'city', 'district', 'state'] as const) {
    if (filters[field].trim()) query[field] = filters[field].trim();
  }
  // The Desk accepts inclusive instants. Date inputs describe browser-local calendar days.
  if (filters.dateFrom) query.dateFrom = new Date(`${filters.dateFrom}T00:00:00.000`).toISOString();
  if (filters.dateTo) query.dateTo = new Date(`${filters.dateTo}T23:59:59.999`).toISOString();
  return query;
}

const fieldClass = 'w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm';

export function StoryDeskFilters({ applied, deleted, onApply }: {
  applied: DeskFilters; deleted: boolean; onApply: (f: DeskFilters) => void;
}) {
  const [draft, setDraft] = useState(applied);
  const [preset, setPreset] = useState<DatePreset>('All time');
  const patch = (v: Partial<DeskFilters>) => setDraft(prev => ({ ...prev, ...v }));
  const invalidRange = !!draft.dateFrom && !!draft.dateTo && draft.dateFrom > draft.dateTo;
  return <form className="space-y-3 rounded-xl border bg-white p-4" onSubmit={e => {
    e.preventDefault();
    if (!invalidRange) onApply({ ...draft });
  }}>
    <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
      <label>Review status<select className={fieldClass} disabled={deleted} value={deleted ? 'deleted' : draft.status}
        onChange={e => patch({ status: e.target.value as DeskFilters['status'] })}>
        <option value="">All review states</option>
        {['pending', 'approved', 'rejected', 'withdrawn', ...(deleted ? ['deleted'] : [])].map(s =>
          <option key={s} value={s}>{s[0].toUpperCase() + s.slice(1)}</option>)}
      </select></label>
      <label>Publication status<select className={fieldClass} value={draft.publicationStatus}
        onChange={e => patch({ publicationStatus: e.target.value as DeskFilters['publicationStatus'] })}>
        <option value="">All publication states</option>
        {Object.entries(publicationLabels).map(([value, label]) => <option key={value} value={value}>
          {value === 'not_published' ? 'No verified public edition (includes unverified)' : label}
        </option>)}
      </select></label>
      {([
        ['search', 'Headline contains'], ['reporter', 'Reporter contains'], ['language', 'Stored language code'],
        ['category', 'Stored category'], ['city', 'City'], ['district', 'District'], ['state', 'State'],
      ] as const).map(([key, label]) => <label key={key}>{label}
        <input className={fieldClass} value={draft[key]} onChange={e => patch({ [key]: e.target.value })} />
      </label>)}
      <label>Created date range<select className={fieldClass} value={preset} onChange={e => {
        const p = e.target.value as DatePreset;
        setPreset(p);
        if (p !== 'Custom range') patch(presetRange(p));
      }}>
        {['Today', '7D', 'This month', 'This year', 'All time', 'Custom range'].map(p => <option key={p}>{p}</option>)}
      </select></label>
    </div>
    {preset === 'Custom range' && <div className="flex flex-wrap gap-3">
      <label>From <input type="date" value={draft.dateFrom} onChange={e => patch({ dateFrom: e.target.value })} /></label>
      <label>Through <input type="date" value={draft.dateTo} onChange={e => patch({ dateTo: e.target.value })} /></label>
    </div>}
    {invalidRange && <p role="alert">The end date must not precede the start date.</p>}
    <button className="rounded border px-3 py-1.5 text-sm" type="submit" disabled={invalidRange}>Apply filters</button>
    <span className="ml-3 text-xs text-slate-600">Dates use local time. Filters use stored fields; displayed desk language and category can be derived.</span>
  </form>;
}
