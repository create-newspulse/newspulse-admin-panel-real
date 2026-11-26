import { adminApi } from '@/lib/adminApi';
import { isRecord, isStoryId, responseMismatch, type StoryDeskRow } from '@/lib/communityReporter/api';
import { isReporterContractReady, reporterCanManage, requireReporterContract } from '@/lib/communityReporter/phase5Contract';
import { hasPrivateDraftEvidence, isEditorialSubmission } from '@/lib/communityReporter/editorialScope';

export type DeskAction = 'trash' | 'restore' | 'permanent';
const isTimestamp = (v: unknown) => typeof v === 'string' && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;

export function canPerformDeskAction(action: DeskAction, row: StoryDeskRow, role: unknown) {
  if (!isReporterContractReady() || !reporterCanManage(role) || !isEditorialSubmission(row) || !isStoryId(row.id)) return false;
  switch (action) {
    case 'trash': return row.isDeleted === false && row.canSoftDelete === true;
    case 'restore': return row.isDeleted === true && row.canRestore === true;
    case 'permanent': return row.isDeleted === true && row.canPermanentDelete === true;
    default: return false;
  }
}

// These are receipt-only operations, not editorial decisions or CMS writes.
export async function performDeskAction(action: DeskAction, row: StoryDeskRow, role: unknown) {
  requireReporterContract();
  if (!canPerformDeskAction(action, row, role)) throw new Error('Record action unavailable.');
  const base = `/community-reporter/submissions/${row.id}`;
  const { data } = action === 'permanent'
    ? await adminApi.delete<unknown>(`${base}/permanent`)
    : await adminApi.post<unknown>(`${base}/${action}`);
  const expected = { trash: 'soft_delete', restore: 'restore', permanent: 'permanent_delete' }[action];
  const deleted = action !== 'restore';
  if (!isRecord(data) || hasPrivateDraftEvidence(data) || data.ok !== true || data.success !== true || data.action !== expected ||
      data.id !== row.id || data.affectsLiveSite !== false || data.isDeleted !== deleted) return responseMismatch();
  const after = data.row;
  if (action === 'permanent') {
    if (after !== null) return responseMismatch();
  } else if (!isRecord(after) || hasPrivateDraftEvidence(after) || after.id !== row.id || after.isDeleted !== deleted ||
      after.canSoftDelete !== !deleted || after.canRestore !== deleted || after.canPermanentDelete !== deleted) {
    return responseMismatch();
  }
  if (action === 'trash' && data.alreadyDeleted !== true && !isTimestamp(data.deletedAt)) return responseMismatch();
  if (action === 'restore' && (!isTimestamp(data.restoredAt) || typeof data.status !== 'string' ||
      !data.status.trim() || ['deleted', 'trash'].includes(data.status.trim().toLowerCase()))) return responseMismatch();
}
