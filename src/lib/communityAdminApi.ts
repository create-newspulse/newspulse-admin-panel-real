import { adminApi } from '@/lib/adminApi';
import { isCount, isRecord, responseMismatch } from './communityReporter/api';
import { requireReporterContract } from './communityReporter/phase5Contract';

// getCommunityStats counts CommunitySubmission status values and ReporterContact documents.
// None of its fields counts registered accounts, unique people or published stories.
export async function fetchCommunityStats(signal?: AbortSignal) {
  requireReporterContract();
  const { data } = await adminApi.get<unknown>('/community/stats', { signal });
  if (!isRecord(data) || data.ok === false || data.success === false) return responseMismatch();
  return {
    pendingByStoredStatus: isCount(data.pendingStories) ? data.pendingStories : null,
    directoryContacts: isCount(data.totalReporters) ? data.totalReporters : null,
    directoryContactsMarkedVerified: isCount(data.verifiedJournalists) ? data.verifiedJournalists : null,
  };
}
