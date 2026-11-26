import { adminApi } from '@/lib/adminApi';
import { isCount, isRecord, isStoryId, readPage, responseMismatch, type StoryPage } from './communityReporter/api';
import { requireReporterContract } from './communityReporter/phase5Contract';
import { requireEditorialSubmission } from './communityReporter/editorialScope';

export interface ReporterHistoryRow {
  id: string;
  headline: string;
  status: string | null;
  category: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export async function listReporterStoriesForAdmin(
  contactId: string, page = 1, limit = 25, signal?: AbortSignal,
): Promise<StoryPage<ReporterHistoryRow>> {
  requireReporterContract();
  if (!isStoryId(contactId) || !isCount(page) || page < 1 || !isCount(limit) || limit < 1 || limit > 200) {
    throw new Error('A persisted directory contact ID and valid page are required.');
  }
  const { data } = await adminApi.get<unknown>(`/community-reporter/contacts/${contactId}/stories`, {
    params: { page, limit }, signal,
  });
  if (!isRecord(data) || data.success !== true || data.ok === false) return responseMismatch();
  return readPage(data, page, limit, value => {
    requireEditorialSubmission(value);
    if (!isRecord(value) || !isStoryId(value.id) || typeof value.headline !== 'string') return responseMismatch();
    const optional = (v: unknown) => typeof v === 'string' ? v : null;
    return {
      id: value.id, headline: value.headline, status: optional(value.status), category: optional(value.category),
      createdAt: optional(value.createdAt), updatedAt: optional(value.updatedAt),
    };
  });
}
