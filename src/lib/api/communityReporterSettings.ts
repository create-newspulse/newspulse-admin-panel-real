import { adminApi } from '@/lib/adminApi';
import { reporterIsFounder, requireReporterContract } from '@/lib/communityReporter/phase5Contract';

export interface CommunityReporterSettings {
  myStoriesEnabled: boolean;
}

export async function getCommunityReporterSettings(): Promise<CommunityReporterSettings> {
  const { data, status } = await adminApi.get('/community/settings/community-reporter');
  if (status !== 200 || data?.success !== true || data.ok === false || typeof data.settings?.myCommunityStoriesEnabled !== 'boolean') {
    throw new Error('My Stories availability is unavailable.');
  }
  return { myStoriesEnabled: data.settings.myCommunityStoriesEnabled };
}

export async function updateCommunityReporterSettings(
  payload: CommunityReporterSettings, role: unknown,
): Promise<CommunityReporterSettings> {
  requireReporterContract();
  if (!reporterIsFounder(role) || typeof payload.myStoriesEnabled !== 'boolean') throw new Error('A Founder decision is required.');
  const { status, data } = await adminApi.put('/community/settings/community-reporter', { myCommunityStoriesEnabled: payload.myStoriesEnabled });
  if (status !== 200 || data?.success !== true || data.ok === false || data.settings?.myCommunityStoriesEnabled !== payload.myStoriesEnabled) {
    throw new Error('The settings write was not confirmed. Refresh before retrying.');
  }
  const stored = await getCommunityReporterSettings();
  if (stored.myStoriesEnabled !== payload.myStoriesEnabled) throw new Error('The stored My Stories setting did not match. Refresh before retrying.');
  return stored;
}
