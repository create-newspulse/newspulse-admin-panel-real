import { adminApi } from '@/lib/adminApi';
import { requireReporterContract } from './phase5Contract';
import { requireEditorialSubmission } from './editorialScope';

export const publicationLabels = {
  not_published: 'Not published',
  draft: 'Linked CMS draft',
  scheduled: 'Scheduled',
  published: 'Verified public',
  unpublished: 'Unpublished',
  deleted: 'Linked article deleted',
  unverified: 'Unverified',
} as const;

export type PublicationStatus = keyof typeof publicationLabels;
export type DeskStatusFilter = 'pending' | 'approved' | 'rejected' | 'withdrawn' | 'deleted';
export interface CommunityStoriesQuery {
  status?: DeskStatusFilter;
  publicationStatus?: PublicationStatus;
  search?: string;
  reporter?: string;
  language?: string;
  category?: string;
  city?: string;
  district?: string;
  state?: string;
  dateFrom?: string;
  dateTo?: string;
  page?: number;
  limit?: number;
}

export interface StoryDeskRow {
  id: string;
  headline: string;
  reviewStatus: string;
  publicationStatus: PublicationStatus;
  publicUrl: string | null;
  linkedArticleId: string | null;
  isDeleted: boolean;
  canSoftDelete: boolean;
  canRestore: boolean;
  canPermanentDelete: boolean;
  reporterName: string;
  reporterEmail: string;
  sourceId: string;
  language: string;
  category: string;
  city: string;
  district: string;
  state: string;
  createdAt: string;
  updatedAt: string;
}

export interface StoryPage<T> {
  items: T[];
  total: number;
  page: number;
  limit: number;
  pages: number;
}

export function isStoryId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f\d]{24}$/i.test(value);
}

export function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

export function responseMismatch(): never {
  throw new Error('The reporter response does not match the verified Backend contract.');
}

export function pageCountMatches(total: unknown, size: number, page: number, limit: number): total is number {
  if (!isCount(total) || !isCount(page) || page < 1 || !isCount(limit) || limit < 1 || size > limit) return false;
  const offset = (page - 1) * limit;
  return size === 0 ? offset >= total : offset + size <= total;
}

export function readPage<T extends { id: string }>(
  data: Record<string, unknown>, page: number, limit: number, row: (value: unknown) => T,
): StoryPage<T> {
  const { total, items } = data;
  if (data.page !== page || data.limit !== limit || !Array.isArray(items) ||
      !pageCountMatches(total, items.length, page, limit)) return responseMismatch();
  const rows = items.map(row);
  if (new Set(rows.map(r => r.id.toLowerCase())).size !== rows.length) return responseMismatch();
  return { items: rows, total, page, limit, pages: Math.max(1, Math.ceil(total / limit)) };
}

const reviewStates = new Set([
  'SUBMITTED', 'UNDER_REVIEW', 'NEEDS_REVISION', 'APPROVED', 'REJECTED',
  'WITHDRAWN', 'DELETED', 'ARCHIVED', 'UNKNOWN',
]);
const pendingStates = new Set(['SUBMITTED', 'UNDER_REVIEW', 'NEEDS_REVISION']);
const readerPath = /^\/api\/public\/news\/[a-f\d]{24}\?lang=(en|hi|gu)$/;
const text = (value: unknown) => typeof value === 'string' ? value : '';

function deskRow(value: unknown, query: CommunityStoriesQuery): StoryDeskRow {
  requireEditorialSubmission(value);
  if (!isRecord(value) || !isStoryId(value.id) || typeof value.reviewStatus !== 'string' ||
      !reviewStates.has(value.reviewStatus) || typeof value.publicationStatus !== 'string' ||
      !Object.hasOwn(publicationLabels, value.publicationStatus) || typeof value.isDeleted !== 'boolean') {
    return responseMismatch();
  }
  const publicationStatus = value.publicationStatus as PublicationStatus;
  const published = publicationStatus === 'published';
  if (value.isPublished !== published || (value.published !== undefined && value.published !== published) ||
      (published ? typeof value.publicUrl !== 'string' || !readerPath.test(value.publicUrl) : value.publicUrl !== null)) {
    return responseMismatch();
  }
  const filter = query.publicationStatus;
  if (filter && (filter === 'not_published' ? published : filter !== publicationStatus)) return responseMismatch();
  if (query.status === 'deleted' && (!value.isDeleted || value.reviewStatus !== 'DELETED')) return responseMismatch();
  if (query.status === 'pending' && !pendingStates.has(value.reviewStatus)) return responseMismatch();
  if (query.status && query.status !== 'pending' && query.status !== 'deleted' &&
      value.reviewStatus !== query.status.toUpperCase()) return responseMismatch();

  // History/queue rows do not carry these capabilities. Never synthesize them from review status.
  const manageableType = value.sourceType === null || value.sourceType === 'community' || value.sourceType === 'journalist';
  const consistentCapabilities = typeof value.canSoftDelete === 'boolean' && typeof value.canRestore === 'boolean' &&
    typeof value.canPermanentDelete === 'boolean' &&
    (value.isDeleted ? !value.canSoftDelete : !value.canRestore && !value.canPermanentDelete);
  const recordOnly = manageableType && value.affectsLiveSite === false && consistentCapabilities;
  const inDeleted = query.status === 'deleted' && value.isDeleted;
  return {
    id: value.id, headline: text(value.headline), reviewStatus: value.reviewStatus,
    publicationStatus, publicUrl: published ? String(value.publicUrl) : null,
    linkedArticleId: !['unverified', 'not_published', 'deleted'].includes(publicationStatus) && isStoryId(value.linkedArticleId)
      ? value.linkedArticleId : null,
    isDeleted: value.isDeleted,
    canSoftDelete: recordOnly && !value.isDeleted && value.reviewStatus !== 'DELETED' && value.canSoftDelete === true,
    canRestore: recordOnly && inDeleted && value.canRestore === true,
    canPermanentDelete: recordOnly && inDeleted && value.canPermanentDelete === true,
    reporterName: text(value.reporterName), reporterEmail: text(value.reporterEmail),
    sourceId: text(value.sourceId), language: text(value.language), category: text(value.category),
    city: text(value.city), district: text(value.district), state: text(value.state),
    createdAt: text(value.createdAt), updatedAt: text(value.updatedAt),
  };
}

export async function fetchCommunityStories(query: CommunityStoriesQuery = {}, signal?: AbortSignal): Promise<StoryPage<StoryDeskRow>> {
  requireReporterContract();
  const { page = 1, limit = 25 } = query;
  if (!isCount(page) || page < 1 || !isCount(limit) || limit < 1 || limit > 200) return responseMismatch();
  const { data } = await adminApi.get<unknown>('/community/my-stories', { params: { ...query, page, limit }, signal });
  if (!isRecord(data) || data.ok !== true || data.success === false) return responseMismatch();
  const result = readPage(data, page, limit, row => deskRow(row, query));
  if (data.pages !== result.pages) return responseMismatch();
  return result;
}
