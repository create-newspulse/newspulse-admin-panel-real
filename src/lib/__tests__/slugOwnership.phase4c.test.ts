import { beforeEach, expect, it, vi } from 'vitest';
import { checkSlugAvailability } from '@/lib/slugAvailability';
import type { Article } from '@/lib/api/articles';

const get = vi.hoisted(() => vi.fn());
vi.mock('@/lib/adminApiClient', () => ({ adminApiClient: { get } }));
const parent = '1'.repeat(24), child = '2'.repeat(24), other = '3'.repeat(24);
const edition: Article = { _id: child, title: 'Example', language: 'hi', translationGroupId: 'group', sourceArticleId: parent };
const options = { slug: 'saved', excludeId: child, edition, canonicalSourceId: parent, language: 'hi' as const };
const response = (data: unknown) => get.mockResolvedValue({ status: 200, data });
beforeEach(() => { get.mockReset(); });

it.each(['en', 'hi', 'gu'] as const)('accepts a matching canonical %s edition, not simply an unchanged slug', async language => {
  const row = { ...edition, language, id: child };
  response(row);
  expect(await checkSlugAvailability({ ...options, edition: row, language })).toEqual({ available: true });
  expect(get).toHaveBeenCalledWith('articles/slug/saved', { params: { excludeId: child, lang: language } });
});
it('accepts the mounted no-match contract for a newly chosen slug', async () => {
  response({ exists: false });
  expect((await checkSlugAvailability({ ...options, slug: 'changed' })).available).toBe(true);
});
it.each([
  { ...edition, _id: other }, { ...edition, id: other }, { ...edition, sourceArticleId: other },
  { ...edition, sourceNewsId: other }, { ...edition, lang: 'gu' }, { ...edition, translationKey: 'different' },
  { sourceArticleId: parent }, { ...edition, exists: false }, { exists: false, article: edition },
  { available: true }, { ...edition, _id: other, sourceNewsId: child },
])('refuses foreign, contradictory or unsupported ownership evidence %#', async data => {
  response(data);
  expect((await checkSlugAvailability(options)).available).toBe(false);
});
it.each([403, 404, 405, 409, 503])('does not convert HTTP %i into availability or retry', async status => {
  const err = { response: { status } }; get.mockRejectedValue(err);
  await expect(checkSlugAvailability(options)).rejects.toBe(err);
  expect(get).toHaveBeenCalledTimes(1);
});
