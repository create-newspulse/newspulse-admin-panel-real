import { adminApiClient } from '@/lib/adminApiClient';
import { articleEditionGroupKey, articleEditionLanguage, type Article } from '@/lib/api/articles';
import { articleCmsId } from '@/lib/articleLifecycle';

export type SlugAvailabilityResult = {
  available: boolean;
  reason?: string;
};

export async function checkSlugAvailability(opts: {
  slug: string;
  excludeId?: string | null;
  edition?: Article;
  language?: 'en' | 'hi' | 'gu';
  canonicalSourceId?: string | null;
}): Promise<SlugAvailabilityResult> {
  const slug = (opts.slug || '').trim();
  const excludeId = (opts.excludeId || '').trim();

  if (!slug) return { available: false, reason: 'Slug is required' };

  const endpoint = `articles/slug/${encodeURIComponent(slug)}`;

  const { status, data } = await adminApiClient.get<unknown>(endpoint, {
    params: { ...(excludeId ? { excludeId } : {}), ...(opts.language ? { lang: opts.language } : {}) },
  });
  const denied = { available: false, reason: 'Slug ownership could not be confirmed.' };
  const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  if (status !== 200 || !record(data)) return denied;
  if (data.exists === false && Object.keys(data).length === 1) return { available: true };
  if (['exists', 'available', 'isAvailable', 'article', 'data'].some(key => key in data) ||
      data.ok === false || data.success === false) return denied;
  // The mounted endpoint returns the matching document; excludeId is not a uniqueness verdict.
  // A parent/group reference alone is not the identity of this language edition.
  const owner = opts.edition;
  const mongoId = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{24}$/i.test(v);
  if (!owner || !mongoId(opts.canonicalSourceId) || !mongoId(excludeId) || !mongoId(data._id) ||
      articleCmsId(owner) !== excludeId || (data.id != null && data.id !== data._id) ||
      (data.articleId != null && data.articleId !== excludeId) ||
      (data.sourceNewsId != null && data.sourceNewsId !== excludeId) ||
      (data._id !== excludeId && !(owner._id === data._id && owner.sourceNewsId === excludeId && data.sourceNewsId === excludeId)) ||
      (data.sourceArticleId != null && data.sourceArticleId !== opts.canonicalSourceId) ||
      (data.translationMeta != null && (!record(data.translationMeta) || (data.translationMeta.sourceArticleId != null &&
        data.translationMeta.sourceArticleId !== opts.canonicalSourceId)))) return denied;
  try {
    if (articleEditionLanguage(data) !== opts.language || articleEditionLanguage(owner) !== opts.language ||
        articleEditionGroupKey(data) !== articleEditionGroupKey(owner)) return denied;
  } catch { return denied; }
  return { available: true };
}

export function buildSlugSuggestions(baseSlug: string, count = 3): string[] {
  const base = (baseSlug || '').trim().replace(/-+$/g, '');
  if (!base) return [];
  const c = Math.max(1, Math.min(10, count));
  return Array.from({ length: c }, (_, i) => `${base}-${i + 2}`);
}
