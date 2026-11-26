import { adminApi } from '@/lib/adminApi';
import { isEditorialSubmission, requireEditorialSubmission } from '@/lib/communityReporter/editorialScope';
import { pageCountMatches } from '@/lib/communityReporter/api';
import { reporterIsFounder, requireReporterContract } from '@/lib/communityReporter/phase5Contract';
import type { CommunitySubmission } from '@/types/CommunitySubmission';

const base = '/community-reporter';
export function objectId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{24}$/i.test(value);
}

function submissionPath(id: string) {
  requireReporterContract();
  if (!objectId(id)) throw new Error('Invalid submission reference.');
  return `${base}/submissions/${id}`;
}

function submissionFrom(raw: CommunitySubmission | undefined, id: string): CommunitySubmission {
  requireEditorialSubmission(raw);
  if (!raw || (raw._id ?? raw.id) !== id || (raw.id != null && raw.id !== id) || typeof raw.status !== 'string') {
    throw new Error('Submission identity was not confirmed.');
  }
  return { ...raw, id };
}

export async function fetchCommunitySubmissionById(id: string): Promise<CommunitySubmission> {
  const { data, status } = await adminApi.get(submissionPath(id));
  if (status !== 200 || data?.success !== true || data.ok === false) throw new Error('Submission unavailable.');
  return submissionFrom(data.submission, id);
}

export async function fetchCommunitySubmissions(params: { page?: number; limit?: number; status?: string; sourceType?: string } = {}): Promise<CommunitySubmission[]> {
  requireReporterContract();
  const { data, status } = await adminApi.get(`${base}/submissions`, { params });
  if (status !== 200 || data?.success !== true || data.ok === false || !Array.isArray(data.submissions)) throw new Error('Submission list unavailable.');
  data.submissions.forEach(requireEditorialSubmission);
  return data.submissions;
}

export async function listCommunityReporterQueue(params: { status: 'pending' | 'rejected'; page: number; limit: number; sourceType?: string }) {
  requireReporterContract();
  const { data, status } = await adminApi.get(`${base}/queue`, { params });
  const meta = data?.meta;
  if (status !== 200 || data?.ok !== true || data.success === false || !Array.isArray(data.items)
    || !meta || meta.page !== params.page || meta.limit !== params.limit || meta.statusFilter !== params.status
    || !pageCountMatches(meta.total, data.items.length, params.page, params.limit)) throw new Error('Queue page unavailable.');
  // A leaking page invalidates its total as well. Do not keep the remaining rows or retry on another route.
  data.items.forEach(requireEditorialSubmission);
  return { items: data.items as CommunitySubmission[], total: meta.total as number };
}

export function reviewable(status: unknown) {
  return typeof status === 'string' && /^(submit|submitted|new|pending|under_review|underreview|review|ai_reviewed|pending_founder|pending_founder_review|pendingfounder|pendingfounderreview|needs_revision|revision_requested)$/i.test(status);
}

export function feedbackEligible(story: CommunitySubmission) {
  return isEditorialSubmission(story) && !story.isDeleted && !story.withdrawnAt && /^(approved|rejected|needs_revision|revision_requested|published)$/i.test(story.status);
}

export async function decideSubmission(selected: CommunitySubmission, decision: 'approve' | 'reject', reason?: string) {
  requireReporterContract();
  requireEditorialSubmission(selected);
  const id = selected.id;
  if ((selected._id != null && selected._id !== id) || selected.isDeleted || selected.withdrawnAt ||
      selected.sourceType === 'youth_pulse' || (!reviewable(selected.status) &&
      !(decision === 'approve' && /^(approved|published|published_final)$/i.test(selected.status)))) throw new Error('Decision unavailable.');
  const { status, data } = await adminApi.post(`${submissionPath(id)}/decision`, {
    decision, ...(decision === 'reject' && reason?.trim() ? { rejectReason: reason.trim() } : {}),
  });
  if (status !== 200 || data?.ok !== true || data.success !== true) throw new Error('Decision not confirmed.');
  const story = submissionFrom(data.submission, id);
  if (decision === 'reject') {
    if (!/^rejected$/i.test(story.status)) throw new Error('Rejection not confirmed.');
    return { story, articleId: null, created: false };
  }
  if (!/^(approved|published|published_final)$/i.test(story.status) || typeof data.created !== 'boolean'
    || !objectId(data.articleId) || story.linkedArticleId !== data.articleId) throw new Error('CMS handoff not confirmed.');
  return { story, articleId: data.articleId, created: data.created as boolean };
}

export async function releaseReporterFeedback(role: unknown, story: CommunitySubmission, text: string | null) {
  if (!reporterIsFounder(role) || !feedbackEligible(story)) throw new Error('Founder and existing decision required.');
  const reporterFeedback = text === null ? null : text.trim();
  if (reporterFeedback !== null && (!reporterFeedback || reporterFeedback.length > 2000)) throw new Error('Invalid reporter feedback.');
  const { status, data } = await adminApi.patch(`${submissionPath(story.id)}/reporter-feedback`, { reporterFeedback });
  if (status !== 200 || data?.ok !== true || data.success === false) throw new Error('Reporter feedback not confirmed.');
}

export async function appendPrivateProfileNote(story: CommunitySubmission, note: string) {
  requireReporterContract();
  requireEditorialSubmission(story);
  // The note belongs to the staff profile, not to a mailbox, directory contact or reporter account.
  if (!objectId(story.reporterProfileId) || story.isDeleted || !note.trim()) throw new Error('A linked staff profile and note are required.');
  const { status, data } = await adminApi.post(`${base}/network/profiles/${story.reporterProfileId}/notes`, { message: note.trim() });
  if (status !== 200 || data?.ok !== true || data.success === false) throw new Error('Private profile note not confirmed.');
}
