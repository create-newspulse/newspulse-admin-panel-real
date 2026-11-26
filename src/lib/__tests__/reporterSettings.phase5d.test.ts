import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getCommunityReporterSettings, updateCommunityReporterSettings } from '@/lib/api/communityReporterSettings';
import { patchFounderFeatureToggles } from '@/lib/adminApi';
import { useVerifiedReporterFixture } from '@/tests/verifiedReporterBackend';

useVerifiedReporterFixture();

const http = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), patch: vi.fn() }));
vi.mock('@/lib/api', () => ({ adminApi: http, api: {}, adminUrl: (p: string) => p, apiUrl: (p: string) => p, getAuthToken: () => null }));
beforeEach(() => { vi.resetAllMocks(); vi.stubEnv('VITE_COMMUNITY_REPORTER_CONTRACT', 'phase5ab'); });
afterEach(() => vi.unstubAllEnvs());

const receipt = (enabled: boolean) => ({ status: 200, data: { success: true, settings: { myCommunityStoriesEnabled: enabled } } });
it('retains authorized GET on old deployment and blocks My Stories PUT before dispatch', async () => {
  vi.stubEnv('VITE_COMMUNITY_REPORTER_CONTRACT', ''); http.get.mockResolvedValue(receipt(false));
  expect(await getCommunityReporterSettings()).toEqual({ myStoriesEnabled: false });
  await expect(updateCommunityReporterSettings({ myStoriesEnabled: true }, 'founder')).rejects.toThrow();
  expect(http.put).not.toHaveBeenCalled();
});
it('sends the single correct My Stories field, Founder only, then reads back', async () => {
  http.put.mockResolvedValue(receipt(true)); http.get.mockResolvedValue(receipt(true));
  await expect(updateCommunityReporterSettings({ myStoriesEnabled: true }, 'admin')).rejects.toThrow();
  expect(http.put).not.toHaveBeenCalled();
  expect(await updateCommunityReporterSettings({ myStoriesEnabled: true }, 'founder')).toEqual({ myStoriesEnabled: true });
  expect(http.put.mock.calls).toEqual([['/community/settings/community-reporter', { myCommunityStoriesEnabled: true }]]);
});
it('does not report a stored change if the receipt or independent read disagrees', async () => {
  http.put.mockResolvedValueOnce({ status: 200, data: {} }).mockResolvedValueOnce(receipt(false));
  http.get.mockResolvedValue(receipt(true));
  for (let n = 0; n < 2; n++) await expect(updateCommunityReporterSettings({ myStoriesEnabled: false }, 'founder')).rejects.toThrow();
});
it('preserves all other Founder switches and rejects non-Founders or incomplete read-back', async () => {
  const closed = { communityReporterClosed: true, reporterPortalClosed: false, youthPulseSubmissionsClosed: true };
  http.get.mockResolvedValueOnce({ data: { settings: closed } }).mockResolvedValueOnce({ data: { settings: {} } });
  http.patch.mockResolvedValue({ status: 200, data: { ok: true, settings: closed } });
  await expect(patchFounderFeatureToggles({ reporterPortalClosed: false }, 'editor')).rejects.toThrow(); expect(http.patch).not.toHaveBeenCalled();
  expect(await patchFounderFeatureToggles({ reporterPortalClosed: false }, 'founder')).toMatchObject(closed);
  const [path, payload] = http.patch.mock.calls[0]; expect(path).toBe('/founder/feature-toggles');
  expect(payload).toEqual({ reporterPortalClosed: false });
  await expect(patchFounderFeatureToggles({ reporterPortalClosed: false }, 'founder')).rejects.toThrow();
});
it('requires a matching write receipt even when a fallback GET might return the desired default', async () => {
  const flags = { communityReporterClosed: false, reporterPortalClosed: false, youthPulseSubmissionsClosed: false };
  http.get.mockResolvedValue({ data: { settings: flags } });
  http.patch.mockResolvedValue({ status: 200, data: { ok: true, settings: { ...flags, reporterPortalClosed: true } } });
  await expect(patchFounderFeatureToggles({ reporterPortalClosed: false }, 'founder')).rejects.toThrow();
  expect(http.get).not.toHaveBeenCalled();
});
