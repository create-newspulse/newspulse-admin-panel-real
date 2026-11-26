import { Fragment } from 'react';
import { Link } from 'react-router-dom';
import { apiUrl } from '@/lib/api';
import { canPerformDeskAction, type DeskAction } from '@/lib/api/communityStoryDeskActions';
import { publicationLabels, type StoryDeskRow } from '@/lib/communityReporter/api';
import StoryStatusPill from './StoryStatusPill';

export interface StoryDeskColumns {
  district: boolean;
  state: boolean;
  views: boolean;
  reporterEmail: boolean;
  sourceId: boolean;
}
export interface StoryDeskGroup {
  key: string;
  label: string;
  items: StoryDeskRow[];
}
export const actionLabels: Record<DeskAction, string> = {
  trash: 'Move to Deleted', restore: 'Restore', permanent: 'Delete permanently',
};

export function deskDate(value?: string | null) {
  const date = value && new Date(value);
  return date && Number.isFinite(date.getTime()) ? date.toLocaleString() : 'Unavailable';
}

const th = 'px-3 py-3 text-left font-medium';
const td = 'px-3 py-3';

export default function StoryDeskTable({ groups, columns, role, cmsScope, onAction }: {
  groups: StoryDeskGroup[];
  columns: StoryDeskColumns;
  role: unknown;
  cmsScope: 'manage' | 'own' | null;
  onAction: (action: DeskAction, row: StoryDeskRow) => void;
}) {
  return <div className="overflow-x-auto rounded-xl border bg-white">
    <table className="min-w-full text-sm">
      <thead className="bg-slate-50 text-xs text-slate-600"><tr>
        {['Title', 'Reporter', ...(columns.reporterEmail ? ['Reporter email'] : []), 'Review', 'Publication',
          'Desk language', 'Category', 'City', ...(columns.district ? ['District'] : []), ...(columns.state ? ['State'] : []),
          ...(columns.views ? ['Views'] : []), ...(columns.sourceId ? ['Source ID'] : []),
          'Created', 'Updated', 'Actions'].map(label => <th className={th} key={label}>{label}</th>)}
      </tr></thead>
      <tbody className="divide-y">
        {groups.map(group => <Fragment key={group.key}>
          <tr><th scope="rowgroup" colSpan={10 + Object.values(columns).filter(Boolean).length}
            className="bg-slate-50 px-3 py-2 text-left text-xs">{group.label} · {group.items.length} on this page</th></tr>
          {group.items.map(row => {
            const detail = `/admin/community-reporter/${row.id}?from=my-stories`;
            return <tr key={row.id}>
              <td className={td}>{row.headline || 'Untitled'}</td>
              <td className={td}>{row.reporterName || '—'}</td>
              {columns.reporterEmail && <td className={td}>{row.reporterEmail || '—'}</td>}
              <td className={td}><StoryStatusPill status={row.reviewStatus} /></td>
              <td className={td}>{publicationLabels[row.publicationStatus]}</td>
              {[row.language.toUpperCase(), row.category, row.city].map((s, i) => <td key={i} className={td}>{s || '—'}</td>)}
              {columns.district && <td className={td}>{row.district || '—'}</td>}
              {columns.state && <td className={td}>{row.state || '—'}</td>}
              {columns.views && <td className={td}>Unavailable</td>}
              {columns.sourceId && <td className={td}>{row.sourceId || '—'}</td>}
              <td className={td}>{deskDate(row.createdAt)}</td><td className={td}>{deskDate(row.updatedAt)}</td>
              <td className={td}><details>
                <summary className="cursor-pointer text-blue-700">Actions</summary>
                <div className="mt-2 grid gap-2 text-xs">
                  <Link to={detail}>View review details</Link>
                  <Link to={detail} target="_blank" rel="noopener noreferrer">Review in new tab</Link>
                  {row.publicUrl && <a href={apiUrl(row.publicUrl)} target="_blank" rel="noopener noreferrer">Open verified reader API</a>}
                  {row.linkedArticleId && cmsScope && <Link to={cmsScope === 'manage'
                    ? `/admin/articles/${row.linkedArticleId}/edit` : `/draft-desk/${row.linkedArticleId}`}
                    target="_blank" rel="noopener noreferrer">Open linked CMS article</Link>}
                  {(Object.keys(actionLabels) as DeskAction[]).filter(action => canPerformDeskAction(action, row, role))
                    .map(action => <button key={action} type="button" className="text-left text-red-700"
                      onClick={() => onAction(action, row)}>{actionLabels[action]}</button>)}
                </div>
              </details></td>
            </tr>;
          })}
        </Fragment>)}
      </tbody>
    </table>
  </div>;
}
