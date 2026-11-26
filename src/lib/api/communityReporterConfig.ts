import { getCommunityReporterSettings, updateCommunityReporterSettings } from './communityReporterSettings';

export interface CommunityReporterConfig {
  communityMyStoriesEnabled: boolean;
}

export async function getCommunityReporterConfig(): Promise<CommunityReporterConfig> {
  const saved = await getCommunityReporterSettings();
  return { communityMyStoriesEnabled: saved.myStoriesEnabled };
}

export async function updateCommunityReporterConfig(config: CommunityReporterConfig, role: unknown): Promise<CommunityReporterConfig> {
  const saved = await updateCommunityReporterSettings({ myStoriesEnabled: config.communityMyStoriesEnabled }, role);
  return { communityMyStoriesEnabled: saved.myStoriesEnabled };
}
