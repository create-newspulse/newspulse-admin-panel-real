import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createArticle, createdArticleCmsId, updateArticle, getArticle, getOwnDraft, publishArticle, requeueArticleTranslations, generateMissingArticleTranslations, getArticleTranslationEditions, articleEditionLanguage, articleEditionGroupKey, normalizeArticleLanguageCode, ArticleEditionIdentityError, type Article, type ArticleMutationResponse, type ArticleTranslationEditions } from '@/lib/api/articles';
import apiClient from '@/lib/api';
import toast from 'react-hot-toast';
import { verifyLanguage, readability } from '@/lib/api/language';
import TagInput from '@/components/ui/TagInput';
import Accordion, { type AccordionItem } from '@/components/ui/Accordion';
import ConfirmModal from '@/components/ui/ConfirmModal';
import { uniqueSlug } from '@/lib/slug';
import { readingTimeSec } from '@/lib/readtime';
import RichTextEditor from '@/components/editor/RichTextEditor';
import { usePublishFlag } from '@/context/PublishFlagContext';
import { normalizeError } from '@/lib/error';
import { articleCmsId, articleFollowUpWarning, ArticleSaveProgressError, normalizeArticleError, refreshArticleQueries } from '@/lib/articleLifecycle';
import { useEditorialAccess } from '@/hooks/useEditorialAccess';
import { useUnsavedChanges } from '@/hooks/useUnsavedChanges';
import PreviewModal from '@/components/preview/PreviewModal';
import { buildSlugSuggestions, checkSlugAvailability } from '@/lib/slugAvailability';
import CoverImageUpload from '@/components/articles/CoverImageUpload';
import MediaLibrarySelector, { type MediaLibraryAsset } from '@/components/media/MediaLibrarySelector';
import { getMediaStatus, uploadCoverImage } from '@/lib/api/media';
import { ARTICLE_CATEGORY_OPTIONS, isAllowedArticleCategoryKey, normalizeArticleCategoryKey } from '@/lib/articleCategories';
import { generateArticleSlug } from '@/lib/articleSlug';
import { stripHtmlToText } from '@/lib/richText';
import { YOUTH_PULSE_TRACK_OPTIONS, YOUTH_PULSE_TRACK_LABELS, normalizeYouthPulseTrack, type YouthPulseTrack } from '@/lib/youthPulseTracks';
import { FAITH_CULTURE_TOPIC_OPTIONS, isFaithCultureTopic } from '@/lib/faithCultureTopics';
import { useAuth } from '@context/AuthContext';
import { getEffectiveSpecialRights, normalizeRoleId } from '@/lib/adminAccessControl';
import PulseDialogueDetailsSection from '@/components/news/PulseDialogueDetailsSection';
import AuthorBylineSection from '@/components/news/AuthorBylineSection';
import TrendingTopicSelector from '@/components/news/TrendingTopicSelector';
import { TopicMembershipSaveError, useArticleTrendingTopics } from '@/hooks/useArticleTrendingTopics';
import { AuthorBylineValidationError, buildAuthorBylinePayload, restoreAuthorByline, type AuthorByline, type AuthorBylineRequest } from '@/lib/authorByline';
import {
  EMPTY_PULSE_DIALOGUE_VALUE,
  PULSE_DIALOGUE_CATEGORY,
  buildPulseDialoguePayload,
  normalizePulseDialogueFormValue,
  type PulseDialogueContributor,
  type PulseDialogueFormValue,
} from '@/lib/pulseDialogue';

type LangCode = 'en' | 'hi' | 'gu';
type EditorialType = 'editorial' | 'special_story';
type SpotlightPriority = 'normal' | 'important' | 'top';
const DEFAULT_CREATE_LANGUAGE: LangCode = 'gu';
const ARTICLE_LANGUAGE_CODES = ['en', 'hi', 'gu'] as const;
const ARTICLE_LANGUAGE_LABELS: Record<LangCode, string> = {
  en: 'English',
  hi: 'Hindi',
  gu: 'Gujarati',
};
const UNVERIFIED_EDITION_MESSAGE = 'Edition identity is unverified. Verify the complete story before selecting or creating an edition. Your edits are still here.';
const SPOTLIGHT_PRIORITY_OPTIONS: ReadonlyArray<{ value: SpotlightPriority; label: string }> = [
  { value: 'normal', label: 'Normal' },
  { value: 'important', label: 'Important' },
  { value: 'top', label: 'Top Priority' },
];

type ArticleLanguageDraft = {
  title: string;
  slug: string;
  summary: string;
  content: string;
};

type ArticleCoverImage = { url: string; publicId?: string };
type ArticleCoverInput = { revision: number; workspace: number; uploading: boolean };

type ArticleLanguageReviewFields = {
  imageAltText: string;
  seoTitle: string;
  metaDescription: string;
  coverSelection?: { revision: number; image: ArticleCoverImage | null };
};

type LanguageBaseline = { draft: ArticleLanguageDraft; review: ArticleLanguageReviewFields };
type CommittedEdition = { id: string; signature: string; result: ArticleMutationResponse };
type CreatedTranslationSource = { id: string; language: LangCode; generationAttempted: boolean };
type TranslationGenerationRequest = {
  anchorId: string;
  sourceId: string;
  languages: LangCode[];
  createdSource?: CreatedTranslationSource;
};

function verifyGeneratedEditions(
  before: ArticleTranslationEditions, after: ArticleTranslationEditions,
  request: TranslationGenerationRequest, result: ArticleMutationResponse,
): boolean {
  function reject(): never {
    throw new ArticleEditionIdentityError('The generation acknowledgement does not match the verified CMS story. Founder review is required.');
  }
  const sourceBefore = before.rows.find(row => articleCmsId(row) === request.sourceId);
  const sourceAfter = after.rows.find(row => articleCmsId(row) === request.sourceId);
  if (!sourceBefore || !sourceAfter || before.anchorId !== after.anchorId
    || before.generationSourceId !== request.sourceId || after.generationSourceId !== request.sourceId
    || after.canonicalSourceId !== request.sourceId
    || sourceBefore.lang !== sourceAfter.lang) {
    reject();
  }
  const oldSourceGroup = articleEditionGroupKey(sourceBefore);
  const newSourceGroup = articleEditionGroupKey(sourceAfter);
  const initializesGroup = !oldSourceGroup;
  if ((before.translationGroupId && before.translationGroupId !== after.translationGroupId)
    || newSourceGroup !== after.translationGroupId || (initializesGroup && !newSourceGroup)) reject();
  for (const row of before.rows) {
    const next = after.rows.find(candidate => candidate.lang === row.lang);
    if (!next || articleCmsId(next) !== articleCmsId(row)
      || (!(initializesGroup && articleCmsId(row) === request.sourceId)
        && articleEditionGroupKey(row) !== articleEditionGroupKey(next))) reject();
  }

  const receipt: Record<string, unknown> = { ...result };
  const receiptGroup = articleEditionGroupKey(receipt);
  if ((initializesGroup || 'translationGroupId' in receipt || 'translationKey' in receipt)
    && receiptGroup !== newSourceGroup) reject();
  if ((initializesGroup || 'sourceLanguage' in receipt)
    && normalizeArticleLanguageCode(receipt.sourceLanguage) !== sourceBefore.lang) reject();
  if (['sourceArticleId', 'sourceNewsId'].some(key => key in receipt && receipt[key] !== request.sourceId)) reject();
  const targets = receipt.targetLanguages;
  if (initializesGroup || targets !== undefined) {
    if (!Array.isArray(targets) || targets.length !== request.languages.length
      || new Set(targets).size !== targets.length
      || targets.some(code => !isLangCode(code) || !request.languages.includes(code))) reject();
  }
  if (initializesGroup && receipt.status !== 'review_required') reject();
  const acknowledged = new Set<string>();
  for (const field of ['created', 'updated', 'skipped', 'failed'] as const) {
    const value = receipt[field];
    if (value === undefined && !initializesGroup) continue;
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      reject();
    }
    const entries: Array<[string, unknown]> = Object.entries(value);
    if ((field === 'updated' || field === 'failed') && entries.length) reject();
    for (const [code, entry] of entries) {
      let id = entry;
      if (field === 'skipped') {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)
          || !('reason' in entry) || (entry.reason !== 'exists' && entry.reason !== 'human_edited')
          || !('id' in entry)) reject();
        id = entry.id;
      }
      const edition = after.rows.find(row => row.lang === code);
      if (!isLangCode(code) || !request.languages.includes(code) || acknowledged.has(code)
        || typeof id !== 'string' || !edition || articleCmsId(edition) !== id) reject();
      acknowledged.add(code);
    }
  }
  if (initializesGroup && request.languages.some(code => !acknowledged.has(code))) reject();
  return initializesGroup;
}

function editionFingerprint(draft: ArticleLanguageDraft, review: ArticleLanguageReviewFields): string {
  return JSON.stringify([draft.title, draft.slug, draft.summary, draft.content, review.imageAltText, review.seoTitle, review.metaDescription, review.coverSelection]);
}

const EMPTY_LANGUAGE_DRAFT: ArticleLanguageDraft = {
  title: '',
  slug: '',
  summary: '',
  content: '',
};

const EMPTY_LANGUAGE_REVIEW_FIELDS: ArticleLanguageReviewFields = {
  imageAltText: '',
  seoTitle: '',
  metaDescription: '',
};

function hasAnyLanguageDraftContent(draft: ArticleLanguageDraft | null | undefined): boolean {
  if (!draft) return false;
  return !!(draft.title.trim() || draft.slug.trim() || draft.summary.trim() || draft.content.trim());
}

function getArticleDraftFromRecord(record: any): ArticleLanguageDraft {
  return {
    title: String(record?.title || ''),
    slug: String(record?.slug || ''),
    summary: String(record?.summary || record?.description || ''),
    content: String(record?.content ?? record?.body ?? ''),
  };
}

function getArticleReviewFieldsFromRecord(record: any): ArticleLanguageReviewFields {
  return {
    imageAltText: String(record?.imageAltText ?? record?.imageAlt ?? record?.altText ?? record?.coverImageAlt ?? ''),
    seoTitle: String(record?.seoTitle ?? record?.metaTitle ?? ''),
    metaDescription: String(record?.metaDescription ?? record?.seoDescription ?? ''),
  };
}

function getArticleCoverImage(record: {
  coverImage?: unknown; coverImageUrl?: unknown; imageUrl?: unknown; imageURL?: unknown;
  featuredImage?: unknown; mediaUrl?: unknown;
} | null | undefined): ArticleCoverImage | null {
  const field = record?.coverImage;
  const cover = field && typeof field === 'object' && !Array.isArray(field) ? field as Record<string, unknown> : null;
  const url = String(cover?.url || cover?.secureUrl || cover?.secure_url
    || record?.coverImageUrl || record?.imageUrl || record?.imageURL
    || (typeof field === 'string' ? field : '') || record?.featuredImage || record?.mediaUrl || '').trim();
  const publicId = String(cover?.publicId || cover?.public_id || '').trim();
  return url ? { url, publicId: publicId || undefined } : null;
}

function createTranslationGroupId(seed: string): string {
  const base = generateArticleSlug({ title: seed || 'article' }) || 'article';
  return `${base}-${Date.now().toString(36)}`;
}

function normalizeEditorialType(input: any): EditorialType {
  const v = String(input || '').trim().toLowerCase();
  return v === 'special_story' ? 'special_story' : 'editorial';
}

function normalizeSpotlightPriority(input: any): SpotlightPriority {
  const v = String(input ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (v === 'top' || v === 'top_priority' || v === '2') return 'top';
  if (v === 'important' || v === '1') return 'important';
  return 'normal';
}

function isArticleEditorDebugEnabled(): boolean {
  try {
    const w: any = window as any;
    if (w && w.__np_debug_article_editor) return true;
  } catch {}
  try {
    return localStorage.getItem('np_debug_article_editor') === '1';
  } catch {
    return false;
  }
}

function logArticleEditorDebug(label: string, payload: Record<string, any>): void {
  if (!isArticleEditorDebugEnabled()) return;
  console.log(`[ArticleForm] ${label}`, payload);
}

function getRelatedArticleIds(input: any): string[] {
  const values = [
    input?.linkedArticleId,
    input?.articleId,
    input?.id,
    input?._id,
  ];
  return values
    .map((value) => String(value || '').trim())
    .filter(Boolean);
}

function normalizeLang(input: any): LangCode {
  const v = String(input || '').trim().toLowerCase();
  if (v === 'en' || v === 'hi' || v === 'gu') return v;
  return 'en';
}

function getVariantStatus(input: any): string {
  if (!input) return '';
  const raw = String(input?.status ?? input?.state ?? input?.publishStatus ?? '').trim().toLowerCase();
  if (raw) return raw;
  if (input?.isPublished || String(input?.publishedAt ?? input?.publishAt ?? '').trim()) return 'published';
  return '';
}

function isLangCode(input: any): input is LangCode {
  return input === 'en' || input === 'hi' || input === 'gu';
}

function extractSourceLanguage(...inputs: any[]): LangCode | null {
  for (const input of inputs) {
    const raw = String(
      input?.sourceLanguage
      ?? input?.originalLanguage
      ?? input?.baseLanguage
      ?? input?.sourceLang
      ?? input?.originalLang
      ?? input?.baseLang
      ?? ''
    ).trim().toLowerCase();
    if (isLangCode(raw)) return raw;
  }
  return null;
}

function extractSourceArticle(...inputs: any[]): any | null {
  for (const input of inputs) {
    const candidate = input?.sourceArticle ?? input?.originalArticle ?? input?.baseArticle ?? null;
    if (candidate && typeof candidate === 'object') return candidate;
  }
  return null;
}

type TranslationBadgeTone = 'ok' | 'warn' | 'muted';

type TranslationSyncState = 'source' | 'synced' | 'needs-refresh' | 'regenerating' | 'failed';

type TranslationSyncEntry = {
  state: TranslationSyncState;
  detail?: string;
};

function getTranslationBadges(v: any | null): Array<{ text: string; tone: TranslationBadgeTone }> {
  if (!v) return [{ text: 'Unverified', tone: 'warn' }];

  const badges: Array<{ text: string; tone: TranslationBadgeTone }> = [];
  if (v?.__isSource) badges.push({ text: 'Source', tone: 'muted' });

  const variantStatus = getVariantStatus(v);
  if (variantStatus === 'published') badges.push({ text: 'Published', tone: 'ok' });
  else if (variantStatus === 'scheduled') badges.push({ text: 'Ready', tone: 'muted' });
  else badges.push({ text: 'Ready', tone: 'ok' });

  return badges;
}

function getTranslationSyncTone(state: TranslationSyncState): TranslationBadgeTone {
  if (state === 'source') return 'muted';
  if (state === 'synced') return 'ok';
  if (state === 'failed') return 'warn';
  return 'muted';
}

function getTranslationSyncLabel(state: TranslationSyncState): string {
  if (state === 'source') return 'Source';
  if (state === 'synced') return 'Synced';
  if (state === 'needs-refresh') return 'Needs Refresh';
  if (state === 'regenerating') return 'Regenerating';
  return 'Failed';
}

function extractTranslationStatus(article: any): string | null {
  if (!article) return null;
  const raw =
    article.translationStatus ??
    article.translation_status ??
    article.translationState ??
    article.translation_state ??
    article.translation?.status ??
    article.translations?.status;

  if (!raw) return null;
  if (typeof raw === 'string') return raw;
  if (typeof raw === 'object' && typeof raw.status === 'string') return raw.status;
  return String(raw);
}

type ScriptKind = 'latin' | 'devanagari' | 'gujarati';
const RE_LATIN = /\p{Script=Latin}/u;
const RE_DEVANAGARI = /\p{Script=Devanagari}/u;
const RE_GUJARATI = /\p{Script=Gujarati}/u;

function expectedScriptForLang(lang: LangCode): ScriptKind {
  if (lang === 'hi') return 'devanagari';
  if (lang === 'gu') return 'gujarati';
  return 'latin';
}

function formatScriptKind(k: ScriptKind): string {
  if (k === 'devanagari') return 'Devanagari';
  if (k === 'gujarati') return 'Gujarati';
  return 'Latin';
}

function analyzeScripts(text: string): { latin: number; devanagari: number; gujarati: number; total: number } {
  const raw = String(text || '');
  let latin = 0;
  let devanagari = 0;
  let gujarati = 0;

  for (const ch of raw) {
    if (RE_GUJARATI.test(ch)) { gujarati += 1; continue; }
    if (RE_DEVANAGARI.test(ch)) { devanagari += 1; continue; }
    if (RE_LATIN.test(ch)) { latin += 1; continue; }
  }

  const total = latin + devanagari + gujarati;
  return { latin, devanagari, gujarati, total };
}

function mixedScriptWarning(lang: LangCode, label: 'Title' | 'Summary', text: string): string | null {
  const stats = analyzeScripts(text);
  // Keep this lightweight and avoid noise on short strings.
  if (stats.total < 12) return null;

  const expected = expectedScriptForLang(lang);
  const expectedCount = expected === 'latin' ? stats.latin : expected === 'devanagari' ? stats.devanagari : stats.gujarati;
  const expectedShare = expectedCount / stats.total;
  if (expectedShare >= 0.6) return null;

  const candidates: Array<{ kind: ScriptKind; count: number }> = [
    { kind: 'latin', count: stats.latin },
    { kind: 'devanagari', count: stats.devanagari },
    { kind: 'gujarati', count: stats.gujarati },
  ];
  candidates.sort((a, b) => b.count - a.count);
  const dominant = candidates[0];
  const dominantShare = dominant.count / stats.total;

  if (dominant.kind !== expected && dominantShare >= 0.6) {
    return `${label} looks mostly ${formatScriptKind(dominant.kind)}, but Language is set to ${lang}.`;
  }

  const present = candidates.filter((c) => (c.count / stats.total) >= 0.2).map((c) => formatScriptKind(c.kind));
  if (present.length >= 2 && expectedShare < 0.4) {
    return `${label} mixes ${present.join(' + ')} scripts; consider adjusting Language or text.`;
  }

  return null;
}

function toDateTimeLocalValue(input: any): string {
  const raw = String(input || '').trim();
  if (!raw) return '';
  const date = new Date(raw);
  if (!Number.isFinite(date.getTime())) return '';
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

function toIsoDateTime(input: string): string | undefined {
  const raw = String(input || '').trim();
  if (!raw) return undefined;
  const date = new Date(raw);
  if (!Number.isFinite(date.getTime())) return undefined;
  return date.toISOString();
}

const GUJARAT_DISTRICTS: ReadonlyArray<{ label: string; slug: string }> = [
  { label: 'Ahmedabad', slug: 'ahmedabad' },
  { label: 'Amreli', slug: 'amreli' },
  { label: 'Anand', slug: 'anand' },
  { label: 'Aravalli', slug: 'aravalli' },
  { label: 'Banaskantha', slug: 'banaskantha' },
  { label: 'Bharuch', slug: 'bharuch' },
  { label: 'Bhavnagar', slug: 'bhavnagar' },
  { label: 'Botad', slug: 'botad' },
  { label: 'Chhota Udaipur', slug: 'chhota-udaipur' },
  { label: 'Dahod', slug: 'dahod' },
  { label: 'Dang', slug: 'dang' },
  { label: 'Devbhoomi Dwarka', slug: 'devbhoomi-dwarka' },
  { label: 'Gandhinagar', slug: 'gandhinagar' },
  { label: 'Gir Somnath', slug: 'gir-somnath' },
  { label: 'Jamnagar', slug: 'jamnagar' },
  { label: 'Junagadh', slug: 'junagadh' },
  { label: 'Kheda', slug: 'kheda' },
  { label: 'Kutch', slug: 'kutch' },
  { label: 'Mahisagar', slug: 'mahisagar' },
  { label: 'Mehsana', slug: 'mehsana' },
  { label: 'Morbi', slug: 'morbi' },
  { label: 'Narmada', slug: 'narmada' },
  { label: 'Navsari', slug: 'navsari' },
  { label: 'Panchmahal', slug: 'panchmahal' },
  { label: 'Patan', slug: 'patan' },
  { label: 'Porbandar', slug: 'porbandar' },
  { label: 'Rajkot', slug: 'rajkot' },
  { label: 'Sabarkantha', slug: 'sabarkantha' },
  { label: 'Surat', slug: 'surat' },
  { label: 'Surendranagar', slug: 'surendranagar' },
  { label: 'Tapi', slug: 'tapi' },
  { label: 'Vadodara', slug: 'vadodara' },
  { label: 'Vav-Tharad', slug: 'vav-tharad' },
  { label: 'Valsad', slug: 'valsad' },
];

// Key cities (Mahanagarpalika / major metros)
const GUJARAT_CITIES: ReadonlyArray<{ label: string; slug: string }> = [
  { label: 'Ahmedabad', slug: 'ahmedabad' },
  { label: 'Surat', slug: 'surat' },
  { label: 'Vadodara', slug: 'vadodara' },
  { label: 'Rajkot', slug: 'rajkot' },
  { label: 'Bhavnagar', slug: 'bhavnagar' },
  { label: 'Jamnagar', slug: 'jamnagar' },
  { label: 'Junagadh', slug: 'junagadh' },
  { label: 'Gandhinagar', slug: 'gandhinagar' },
];

interface ArticleFormProps {
  mode: 'create' | 'edit';
  id?: string | null; // edit id (preferred)
  articleId?: string; // legacy prop alias
  initialValues?: Partial<Article>; // pre-fetched data (edit)
  onSubmit?: (payload: Record<string, any>) => Promise<any>; // override create/update
  onDone?: () => void;
  userRole?: 'writer'|'editor'|'admin'|'founder';
  onDirtyChange?: (dirty: boolean) => void;
  defaultSponsored?: boolean;
}

export const ArticleForm: React.FC<ArticleFormProps> = ({
  id,
  articleId,
  mode,
  initialValues,
  onSubmit,
  onDone = ()=>{},
  userRole='writer',
  onDirtyChange,
  defaultSponsored = false,
}) => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { user } = useAuth();
  const editorialAccess = useEditorialAccess();
  const effectiveUserRole = normalizeRoleId(user?.role || userRole);
  const effectiveSpecialRights = useMemo(() => getEffectiveSpecialRights(user), [user]);
  const canGenerateNewStoryTranslations = editorialAccess.canCreateNews;
  const canGenerateMissingEditions = editorialAccess.canEditNews;
  const liveCreationGenerationAccessRef = useRef(canGenerateNewStoryTranslations);
  liveCreationGenerationAccessRef.current = canGenerateNewStoryTranslations;
  const liveGenerationAccessRef = useRef(canGenerateMissingEditions);
  liveGenerationAccessRef.current = canGenerateMissingEditions;
  // resolve edit id
  const initialEditId = id || articleId || null;
  const [effectiveId, setEffectiveId] = useState<string | null>(initialEditId);
  const [saveHydrationVersion, setSaveHydrationVersion] = useState(0);
  const [lifecycleMessage, setLifecycleMessage] = useState<string | null>(null);
  const [needsLatestRefresh, setNeedsLatestRefresh] = useState(false);
  const [refreshingArticle, setRefreshingArticle] = useState(false);
  const mutationInFlightRef = useRef(false);
  const publishFlowInFlightRef = useRef(false);
  const autosavePausedRef = useRef(false);
  const hydratedArticleIdRef = useRef<string | null>(null);
  const mutationTargetIdRef = useRef<string | null>(initialEditId);
  const workspaceVersionRef = useRef(0);
  const languageBaselinesRef = useRef<Partial<Record<LangCode, LanguageBaseline>>>({});
  const coverSelectionRevisionRef = useRef(0);
  const coverInputsRef = useRef<Partial<Record<LangCode, ArticleCoverInput>>>({});
  const committedEditionsRef = useRef<Partial<Record<LangCode, CommittedEdition>>>({});
  const editionIdsRef = useRef<Partial<Record<LangCode, string>>>({});
  const unknownSaveIdentityRef = useRef(false);
  const createPermissionDeniedRef = useRef(false);
  const refreshRequestRef = useRef<symbol | null>(null);
  const anchorLanguageRef = useRef<LangCode | null>(null);
  const generationInFlightRef = useRef(false);
  const createdTranslationSourceRef = useRef<CreatedTranslationSource | null>(null);
  const explicitCreationGenerationRef = useRef(false);
  const requestedEditionsRef = useRef(new Set<LangCode>());
  const [generationMessage, setGenerationMessage] = useState<string | null>(null);
  // After creating a draft in-place (Add Article), we intentionally avoid refetching
  // the server copy because it can overwrite the in-progress form values.
  const [suppressServerHydration, setSuppressServerHydration] = useState(false);
  useEffect(() => {
    workspaceVersionRef.current += 1;
    setEffectiveId(initialEditId);
    setSuppressServerHydration(false);
    pendingSaveRef.current = false;
    setLifecycleMessage(null);
    setNeedsLatestRefresh(false);
    createPermissionDeniedRef.current = false;
    refreshRequestRef.current = null;
    setRefreshingArticle(false);
    autosavePausedRef.current = false;
    hydratedArticleIdRef.current = null;
    mutationTargetIdRef.current = initialEditId;
    languageBaselinesRef.current = {};
    committedEditionsRef.current = {};
    editionIdsRef.current = {};
    unknownSaveIdentityRef.current = false;
    anchorLanguageRef.current = null;
    createdTranslationSourceRef.current = null;
    explicitCreationGenerationRef.current = false;
    requestedEditionsRef.current.clear();
    setGenerationMessage(null);
    setAutoSummary(false);
    setGenerateTranslationsAfterSave(!initialEditId);
    return () => { workspaceVersionRef.current += 1; };
  }, [initialEditId]);
  const computedMode: 'create'|'edit' = effectiveId ? 'edit' : 'create';
  const qc = useQueryClient();
  // Skip internal fetch if caller provided initialValues
  const { data } = useQuery({
    queryKey: ['articles','one',effectiveId],
    queryFn: ()=> effectiveId ? getArticle(effectiveId) : Promise.resolve(null),
    enabled: !!effectiveId && !initialValues && !suppressServerHydration && editorialAccess.canManageNews,
    retry: false,
  });
  const [title, setTitle] = useState('');
  const [slug, setSlug] = useState('');
  const [autoSlug, setAutoSlug] = useState(!initialEditId);
  const [summary, setSummary] = useState('');
  const [autoSummary, setAutoSummary] = useState(false);
  const [content, setContent] = useState('');
  const [languageDrafts, setLanguageDrafts] = useState<Record<LangCode, ArticleLanguageDraft>>({
    en: { ...EMPTY_LANGUAGE_DRAFT },
    hi: { ...EMPTY_LANGUAGE_DRAFT },
    gu: { ...EMPTY_LANGUAGE_DRAFT },
  });
  const [languageReviewFields, setLanguageReviewFields] = useState<Record<LangCode, ArticleLanguageReviewFields>>({
    en: { ...EMPTY_LANGUAGE_REVIEW_FIELDS },
    hi: { ...EMPTY_LANGUAGE_REVIEW_FIELDS },
    gu: { ...EMPTY_LANGUAGE_REVIEW_FIELDS },
  });
  const [translationTargets, setTranslationTargets] = useState<LangCode[]>(() => ARTICLE_LANGUAGE_CODES.filter((code) => code !== DEFAULT_CREATE_LANGUAGE));
  const [generateTranslationsAfterSave, setGenerateTranslationsAfterSave] = useState(!initialEditId);
  const [translationJobStatus, setTranslationJobStatus] = useState<'waiting' | 'translating' | 'ready' | 'partial' | 'failed' | 'outdated'>('waiting');
  const contentPlain = useMemo(() => stripHtmlToText(content), [content]);
  // Always store ONLY a string identifier for the category in state (slug preferred, else _id).
  const [category, setCategory] = useState<string>('');
  const [editorialType, setEditorialType] = useState<EditorialType>('editorial');
  const [youthPulseTrack, setYouthPulseTrack] = useState<YouthPulseTrack | ''>('');
  // undefined preserves stored metadata; null is an intentional clear. Keep unknown stored strings unchanged.
  const [faithTopic, setFaithTopic] = useState<string | null | undefined>(undefined);
  const [pulseDialogue, setPulseDialogue] = useState<PulseDialogueFormValue>(() => ({ ...EMPTY_PULSE_DIALOGUE_VALUE }));
  const [selectedPulseContributor, setSelectedPulseContributor] = useState<PulseDialogueContributor | null>(null);
  const [authorByline, setAuthorByline] = useState<AuthorByline>({ enabled: false });
  const [authorPhotoUploadPending, setAuthorPhotoUploadPending] = useState(false);
  const [language, setLanguage] = useState<LangCode>(() => (initialEditId ? 'en' : DEFAULT_CREATE_LANGUAGE));
  const trendingTopics = useArticleTrendingTopics({ storyId: effectiveId, lang: language, resetKey: initialEditId });
  const [translationGroupId, setTranslationGroupId] = useState<string>('');
  const [translationStatus, setTranslationStatus] = useState<string | null>(null);
  const [status, setStatus] = useState<'draft'|'scheduled'|'published'>('draft');
  const [statusExplicitlyChanged, setStatusExplicitlyChanged] = useState(false);
  // Keep original status to ensure Save Draft never downgrades/changes live states
  const originalStatusRef = useRef<'draft'|'scheduled'|'published'|'unknown'>('unknown');
  const [tags, setTags] = useState<string[]>([]);
  const [scheduledAt, setScheduledAt] = useState<string>('');
  const [langIssues, setLangIssues] = useState<Record<string, any[]>>({});
  const [readabilityGrade, setReadabilityGrade] = useState<number|undefined>();
  const [readingSeconds, setReadingSeconds] = useState<number|undefined>();
  const [founderOverride, setFounderOverride] = useState(false);
  const autoSaveRef = useRef<number | null>(null);
  const { publishEnabled } = usePublishFlag();
  const livePublishAccessRef = useRef(false);
  livePublishAccessRef.current = editorialAccess.canPublish && publishEnabled;
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewLanguage, setPreviewLanguage] = useState<LangCode>(DEFAULT_CREATE_LANGUAGE);
  const [qualityToolsCollapsed, setQualityToolsCollapsed] = useState(false);
  const [locationTagsCollapsed, setLocationTagsCollapsed] = useState(false);
  const [publishSuccess, setPublishSuccess] = useState<null | {
    viewUrl: string;
    slug: string;
    id?: string | null;
    syncResults?: Partial<Record<LangCode, string>>;
  }>(null);
  const [translationSyncOverrides, setTranslationSyncOverrides] = useState<Partial<Record<LangCode, TranslationSyncEntry>>>({});

  // Cover image (backend-supported field: imageUrl)
  const [coverImage, setCoverImage] = useState<ArticleCoverImage | null>(null);
  // Upload-only: selecting a file uploads it and stores a remote URL.
  const [coverImageFile, setCoverImageFile] = useState<File | null>(null);
  const [isUploadingCover, setIsUploadingCover] = useState(false);
  const [coverUploadOk, setCoverUploadOk] = useState(false);
  const [coverUploadError, setCoverUploadError] = useState<string | null>(null);
  const [coverMediaLibraryOpen, setCoverMediaLibraryOpen] = useState(false);

  const mediaStatusQuery = useQuery({
    queryKey: ['media', 'status'],
    queryFn: () => getMediaStatus(),
    staleTime: 5 * 60 * 1000,
    retry: false,
  });

  const coverUploadEnabled = mediaStatusQuery.data?.uploadEnabled === true;
  const coverUploadStatusText = (() => {
    if (mediaStatusQuery.isLoading) return 'Checking upload availability…';
    if (coverUploadEnabled) return null;

    const s = mediaStatusQuery.data;
    const reason = String(s?.reason || '').trim();
    const message = String(s?.message || '').trim();

    // 1) Explicit Cloudinary misconfig (most actionable)
    if (reason === 'cloudinary_not_configured') {
      return message || 'Cloudinary not configured.';
    }

    // 2) Status endpoint truly missing/invalid response
    if (reason === 'media_status_endpoint_unavailable') {
      return 'Media status endpoint unavailable.';
    }

    // 3) Request failed (network/auth/etc)
    if (reason === 'media_status_request_failed') {
      return 'Status check failed.';
    }

    // Fallback: show backend-provided message when present.
    return message || 'Upload unavailable.';
  })();

  const coverUploadStatusDetail = (() => {
    if (mediaStatusQuery.isLoading) return null;
    if (coverUploadEnabled) return null;

    const s = mediaStatusQuery.data;
    const reason = String(s?.reason || '').trim();
    const message = String(s?.message || '').trim();
    const detail = String((s as any)?.detail || '').trim();

    if (reason === 'cloudinary_not_configured') {
      return detail || null;
    }

    if (reason === 'media_status_endpoint_unavailable') {
      return detail || 'Could not verify upload service.';
    }

    if (reason === 'media_status_request_failed') {
      return message || 'Could not verify upload service.';
    }

    return detail || null;
  })();

  const coverImageUrl = String(coverImage?.url || '').trim();
  const coverImagePublicId = String(coverImage?.publicId || '').trim();

  const countWords = (input: string): number => {
    const raw = String(input || '');
    if (!raw.trim()) return 0;

    // Remove HTML tags (embeds/images/iframes), keep visible text.
    const noHtml = raw.replace(/<[^>]*>/g, ' ');

    // Remove common markdown image/link URL portions while keeping label text.
    const keepMdLabel = noHtml
      // ![alt](url) -> alt
      .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, ' $1 ')
      // [label](url) -> label
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, ' $1 ');

    const cleaned = keepMdLabel
      .replace(/https?:\/\/\S+/g, ' ') // raw URLs
      .replace(/[^\p{L}\p{N}]+/gu, ' ') // keep letters/numbers across languages
      .trim();

    if (!cleaned) return 0;
    return cleaned.split(/\s+/).filter(Boolean).length;
  };

  // Content editing is handled by TipTap RichTextEditor (HTML stored in `content`).

  const wordCount = useMemo(() => countWords(content), [content]);

  const mixedScriptWarnings = useMemo(() => {
    const w1 = mixedScriptWarning(language, 'Title', title);
    const w2 = mixedScriptWarning(language, 'Summary', summary);
    return [w1, w2].filter(Boolean) as string[];
  }, [language, title, summary]);

  // Admin publish contract fields
  const [isBreaking, setIsBreaking] = useState(false);
  const [spotlightEnabled, setSpotlightEnabled] = useState(false);
  const [spotlightPinned, setSpotlightPinned] = useState(false);
  const [spotlightPriority, setSpotlightPriority] = useState<SpotlightPriority>('normal');
  const [spotlightExpiryTime, setSpotlightExpiryTime] = useState('');
  // Publication chronology is read from the Backend, never generated by the editor.
  const [publishedAt, setPublishedAt] = useState('');
  const [state, setState] = useState('');
  const [district, setDistrict] = useState('');
  const [city, setCity] = useState('');
  const [isSponsoredArticle, setIsSponsoredArticle] = useState(Boolean(defaultSponsored));
  const [sponsorBrandName, setSponsorBrandName] = useState('');
  const [sponsorDisclosure, setSponsorDisclosure] = useState('');
  const [sponsorCtaText, setSponsorCtaText] = useState('');
  const [sponsorCtaUrl, setSponsorCtaUrl] = useState('');
  const [inlineImageUploadPending, setInlineImageUploadPending] = useState(false);

  type Snapshot = {
    title: string;
    slug: string;
    summary: string;
    content: string;
    category: string;
    editorialType: EditorialType | '';
    youthPulseTrack: string;
    faithTopic?: string | null;
    pulseDialogue: PulseDialogueFormValue;
    authorByline: AuthorByline;
    language: string;
    translationGroupId: string;
    status: 'draft' | 'scheduled' | 'published';
    tags: string[];
    coverImage: string;
    coverImagePublicId: string;
    coverSelectionRevision: number;
    isBreaking: boolean;
    spotlightEnabled: boolean;
    spotlightPinned: boolean;
    spotlightPriority: SpotlightPriority;
    spotlightExpiryTime: string;
    publishedAt: string;
    state: string;
    district: string;
    city: string;
    isSponsoredArticle: boolean;
    sponsorBrandName: string;
    sponsorDisclosure: string;
    sponsorCtaText: string;
    sponsorCtaUrl: string;
  };

  // Used for dirty-state + publish reset.
  const EMPTY_SNAPSHOT: Snapshot = {
    title: '',
    slug: '',
    summary: '',
    content: '',
    category: '',
    editorialType: '',
    youthPulseTrack: '',
    faithTopic: undefined,
    pulseDialogue: { ...EMPTY_PULSE_DIALOGUE_VALUE },
    authorByline: { enabled: false },
    language: DEFAULT_CREATE_LANGUAGE,
    translationGroupId: '',
    status: 'draft',
    tags: [],
    coverImage: '',
    coverImagePublicId: '',
    coverSelectionRevision: 0,
    isBreaking: false,
    spotlightEnabled: false,
    spotlightPinned: false,
    spotlightPriority: 'normal',
    spotlightExpiryTime: '',
    publishedAt: '',
    state: '',
    district: '',
    city: '',
    isSponsoredArticle: Boolean(defaultSponsored),
    sponsorBrandName: '',
    sponsorDisclosure: '',
    sponsorCtaText: '',
    sponsorCtaUrl: '',
  };

  function resetToNewArticle() {
    if (dirtyRef.current && !window.confirm('Start another article and discard unsaved changes?')) return;
    workspaceVersionRef.current += 1;
    trendingTopics.reset();
    setEffectiveId(null);
    setSuppressServerHydration(false);
    originalStatusRef.current = 'unknown';
    pendingSaveRef.current = false;
    setLifecycleMessage(null);
    setNeedsLatestRefresh(false);
    createPermissionDeniedRef.current = false;
    refreshRequestRef.current = null;
    setRefreshingArticle(false);
    autosavePausedRef.current = false;
    hydratedArticleIdRef.current = null;
    mutationTargetIdRef.current = null;
    languageBaselinesRef.current = {};
    committedEditionsRef.current = {};
    editionIdsRef.current = {};
    unknownSaveIdentityRef.current = false;
    anchorLanguageRef.current = null;
    createdTranslationSourceRef.current = null;
    explicitCreationGenerationRef.current = false;
    requestedEditionsRef.current.clear();
    setGenerationMessage(null);
    setTranslationStatus(null);
    setTranslationSyncOverrides({});
    setTitle('');
    setSlug('');
    setAutoSlug(true);
    setSummary('');
    setAutoSummary(false);
    setContent('');
    setLanguageDrafts({
      en: { ...EMPTY_LANGUAGE_DRAFT },
      hi: { ...EMPTY_LANGUAGE_DRAFT },
      gu: { ...EMPTY_LANGUAGE_DRAFT },
    });
    setLanguageReviewFields({
      en: { ...EMPTY_LANGUAGE_REVIEW_FIELDS },
      hi: { ...EMPTY_LANGUAGE_REVIEW_FIELDS },
      gu: { ...EMPTY_LANGUAGE_REVIEW_FIELDS },
    });
    setTranslationTargets(ARTICLE_LANGUAGE_CODES.filter((code) => code !== DEFAULT_CREATE_LANGUAGE));
    setGenerateTranslationsAfterSave(true);
    setTranslationJobStatus('waiting');
    setCategory('');
    setEditorialType('editorial');
    setYouthPulseTrack('');
    setFaithTopic(undefined);
    setPulseDialogue({ ...EMPTY_PULSE_DIALOGUE_VALUE });
    setSelectedPulseContributor(null);
    setAuthorByline({ enabled: false });
    setLanguage(DEFAULT_CREATE_LANGUAGE);
    setTranslationGroupId('');
    setStatus('draft');
    setTags([]);
    setScheduledAt('');
    setIsBreaking(false);
    setSpotlightEnabled(false);
    setSpotlightPinned(false);
    setSpotlightPriority('normal');
    setSpotlightExpiryTime('');
    setPublishedAt('');
    setState('');
    setDistrict('');
    setCity('');
    setIsSponsoredArticle(Boolean(defaultSponsored));
    setSponsorBrandName('');
    setSponsorDisclosure('');
    setSponsorCtaText('');
    setSponsorCtaUrl('');
    setLangIssues({});
    setReadabilityGrade(undefined);
    setReadingSeconds(undefined);
    setFounderOverride(false);
    setSlugCheck({ status: 'idle' });
    setCoverImage(null);
    setCoverImageFile(null);
    setCoverUploadOk(false);
    setCoverUploadError(null);
    setLastSavedSnapshot(EMPTY_SNAPSHOT);
    setLastSavedAt(null);
    setPublishSuccess(null);
    try {
      const u = new URL(window.location.href);
      u.searchParams.delete('id');
      window.history.replaceState(window.history.state, '', `${u.pathname}${u.search}${u.hash}`);
    } catch {}
  }

  function buildSnapshot(next?: Partial<Snapshot>): Snapshot {
    return {
      title: (next?.title ?? title ?? '').toString(),
      slug: (next?.slug ?? slug ?? '').toString(),
      summary: (next?.summary ?? summary ?? '').toString(),
      content: (next?.content ?? content ?? '').toString(),
      category: (next?.category ?? category ?? '').toString(),
      editorialType: (next?.editorialType ?? (category === 'editorial' ? editorialType : '') ?? '').toString() as Snapshot['editorialType'],
      youthPulseTrack: (next?.youthPulseTrack ?? youthPulseTrack ?? '').toString(),
      faithTopic: next && 'faithTopic' in next
        ? next.faithTopic
        : category === 'faith-culture'
          ? (faithTopic === undefined && lastSavedSnapshot.category === 'faith-culture' ? lastSavedSnapshot.faithTopic : faithTopic)
          : undefined,
      pulseDialogue: next?.pulseDialogue ?? pulseDialogue,
      authorByline: next?.authorByline ?? authorByline,
      language: (next?.language ?? language ?? '').toString(),
      translationGroupId: (next?.translationGroupId ?? translationGroupId ?? '').toString(),
      status: (next?.status ?? status) as Snapshot['status'],
      tags: Array.isArray(next?.tags) ? (next?.tags as string[]) : tags,
      coverImage: (next?.coverImage ?? coverImageUrl ?? '').toString(),
      coverImagePublicId: (next?.coverImagePublicId ?? coverImagePublicId ?? '').toString(),
      coverSelectionRevision: next?.coverSelectionRevision ?? languageReviewFields[language].coverSelection?.revision ?? 0,
      isBreaking: (typeof next?.isBreaking === 'boolean') ? next.isBreaking : isBreaking,
      spotlightEnabled: (typeof next?.spotlightEnabled === 'boolean') ? next.spotlightEnabled : spotlightEnabled,
      spotlightPinned: (typeof next?.spotlightPinned === 'boolean') ? next.spotlightPinned : spotlightPinned,
      spotlightPriority: normalizeSpotlightPriority(next?.spotlightPriority ?? spotlightPriority),
      spotlightExpiryTime: (next?.spotlightExpiryTime ?? spotlightExpiryTime ?? '').toString(),
      publishedAt: (next?.publishedAt ?? publishedAt ?? '').toString(),
      state: (next?.state ?? state ?? '').toString(),
      district: (next?.district ?? district ?? '').toString(),
      city: (next?.city ?? city ?? '').toString(),
      isSponsoredArticle: (typeof next?.isSponsoredArticle === 'boolean') ? next.isSponsoredArticle : isSponsoredArticle,
      sponsorBrandName: (next?.sponsorBrandName ?? sponsorBrandName ?? '').toString(),
      sponsorDisclosure: (next?.sponsorDisclosure ?? sponsorDisclosure ?? '').toString(),
      sponsorCtaText: (next?.sponsorCtaText ?? sponsorCtaText ?? '').toString(),
      sponsorCtaUrl: (next?.sponsorCtaUrl ?? sponsorCtaUrl ?? '').toString(),
    };
  }

  function applyLanguageDraft(code: LangCode, draft: ArticleLanguageDraft) {
    setLanguage(code);
    setTitle(draft.title || '');
    setSlug(draft.slug || '');
    setSummary(draft.summary || '');
    setContent(draft.content || '');
    setAutoSlug(!draft.slug);
    setAutoSummary(false);
  }

  function selectLanguageWorkspace(code: LangCode) {
    if (code === language) return;
    if (mutationInFlightRef.current || publishFlowInFlightRef.current || generationInFlightRef.current) {
      toast.error('Wait for the current save before switching languages.');
      return;
    }
    if (effectiveId && !translationVariants[code]) {
      toast.error(UNVERIFIED_EDITION_MESSAGE);
      return;
    }
    if (dirtyRef.current && !window.confirm('You have unsaved changes. Switch language? Your edits will remain in this workspace until saved.')) return;
    const currentDraft = { title, slug, summary, content };
    const next = { ...languageDrafts, [language]: currentDraft };
    const existingVariant = translationVariants[code];
    const baseline = languageBaselinesRef.current[code]?.draft
      || (existingVariant ? getArticleDraftFromRecord(existingVariant) : { ...EMPTY_LANGUAGE_DRAFT });
    const nextDraft = hasAnyLanguageDraftContent(next[code]) ? next[code] : baseline;
    const nextStatus = getVariantStatus(existingVariant);
    const workspaceStatus = nextStatus === 'published' || nextStatus === 'scheduled' ? nextStatus : 'draft';
    const nextPublishedAt = String(existingVariant?.publishedAt || '');
    const savedCover = getArticleCoverImage(existingVariant);
    const selection = languageReviewFields[code].coverSelection;
    const nextCover = selection && selection.revision !== languageBaselinesRef.current[code]?.review.coverSelection?.revision
      ? selection.image : savedCover;
    setLanguageDrafts(next);
    applyLanguageDraft(code, nextDraft);
    if (effectiveId) {
      setCoverImage(nextCover);
      setCoverImageFile(null);
      setCoverUploadOk(false);
      setCoverUploadError(null);
    }
    setStatus(workspaceStatus);
    originalStatusRef.current = workspaceStatus;
    setPublishedAt(nextPublishedAt);
    setStatusExplicitlyChanged(false);
    setLastSavedSnapshot((previous) => ({
      ...previous, ...baseline, language: code, status: workspaceStatus, publishedAt: nextPublishedAt,
      ...(effectiveId ? {
        coverImage: savedCover?.url || '',
        coverImagePublicId: savedCover?.publicId || '',
        coverSelectionRevision: languageBaselinesRef.current[code]?.review.coverSelection?.revision || 0,
      } : {}),
    }));
  }

  function getDraftForLanguage(code: LangCode): ArticleLanguageDraft {
    if (code === language) return { title, slug, summary, content };
    const draft = languageDrafts[code];
    if (hasAnyLanguageDraftContent(draft)) return draft;
    const variant = translationVariants[code];
    return variant ? getArticleDraftFromRecord(variant) : { ...EMPTY_LANGUAGE_DRAFT };
  }

  function openPreviewForLanguage(code: LangCode) {
    setLanguageDrafts((prev) => ({ ...prev, [language]: { title, slug, summary, content } }));
    setPreviewLanguage(code);
    setPreviewOpen(true);
  }

  function snapshotHash(s: Snapshot): string {
    // Stable JSON: fixed key order + normalized values.
    const normalized: Snapshot = {
      title: (s.title || ''),
      slug: (s.slug || ''),
      summary: (s.summary || ''),
      content: (s.content || ''),
      category: (s.category || ''),
      editorialType: s.category === 'editorial' ? (s.editorialType || 'editorial') : '',
      youthPulseTrack: (s.youthPulseTrack || ''),
      faithTopic: s.category === 'faith-culture' ? s.faithTopic : undefined,
      pulseDialogue: s.category === PULSE_DIALOGUE_CATEGORY ? normalizePulseDialogueFormValue(s.pulseDialogue) : { ...EMPTY_PULSE_DIALOGUE_VALUE },
      authorByline: s.category === PULSE_DIALOGUE_CATEGORY ? { enabled: false } : restoreAuthorByline(s.authorByline),
      language: (s.language || ''),
      translationGroupId: (s.translationGroupId || ''),
      status: (s.status || 'draft'),
      tags: (Array.isArray(s.tags) ? s.tags : []).map((t) => String(t || '').trim()).filter(Boolean),
      coverImage: (s.coverImage || ''),
      coverImagePublicId: (s.coverImagePublicId || ''),
      coverSelectionRevision: s.coverSelectionRevision || 0,
      isBreaking: !!s.isBreaking,
      spotlightEnabled: !!s.spotlightEnabled,
      spotlightPinned: !!s.spotlightPinned,
      spotlightPriority: normalizeSpotlightPriority(s.spotlightPriority),
      spotlightExpiryTime: (s.spotlightExpiryTime || ''),
      publishedAt: (s.publishedAt || ''),
      state: (s.state || ''),
      district: (s.district || ''),
      city: (s.city || ''),
      isSponsoredArticle: !!s.isSponsoredArticle,
      sponsorBrandName: (s.sponsorBrandName || ''),
      sponsorDisclosure: (s.sponsorDisclosure || ''),
      sponsorCtaText: (s.sponsorCtaText || ''),
      sponsorCtaUrl: (s.sponsorCtaUrl || ''),
    };
    return JSON.stringify(normalized);
  }

  // NOTE: Cover image upload is implemented via /media/upload (or legacy /uploads/cover).

  // Slug availability
  const [slugCheck, setSlugCheck] = useState<{
    status: 'idle' | 'checking' | 'available' | 'taken' | 'error';
    checkedSlug?: string;
    message?: string;
    suggestions?: string[];
  }>({ status: 'idle' });
  const slugCheckSeqRef = useRef(0);

  // Categories are a fixed key/label list (ARTICLE_CATEGORY_OPTIONS)
  // to guarantee we send clean, filterable category keys to backend.
  const createCategoryDefault = useMemo(() => {
    return normalizeArticleCategoryKey(searchParams.get('category') || '');
  }, [searchParams]);

  const appliedCreateDefaultsRef = useRef(false);

  useEffect(() => {
    if (appliedCreateDefaultsRef.current) return;
    if (computedMode !== 'create') return;
    appliedCreateDefaultsRef.current = true;
    if (createCategoryDefault === 'editorial') {
      setCategory('editorial');
      setEditorialType('editorial');
    }
  }, [computedMode, createCategoryDefault]);

  const languagesQuery = useQuery({
    queryKey: ['meta', 'languages'],
    queryFn: async () => {
      // Preferred: GET /meta/languages
      try {
        const res = await apiClient.get('/meta/languages');
        const raw = res?.data as any;
        const arr = Array.isArray(raw) ? raw : (Array.isArray(raw?.data) ? raw.data : (Array.isArray(raw?.languages) ? raw.languages : []));
        const list = (arr || []).map((l: any) => (typeof l === 'string' ? l : (l?.code || l?.value || l?.id || ''))).map((s: string) => String(s || '').trim()).filter(Boolean);
        const seen = new Set<string>();
        return list.filter((x: string) => (seen.has(x) ? false : (seen.add(x), true)));
      } catch (e: any) {
        const status = e?.response?.status;
        if (status && status !== 404) throw e;
      }

      // Fallback: GET /admin/meta
      try {
        const res2 = await apiClient.get('/admin/meta');
        const raw2 = res2?.data as any;
        const candidate = raw2?.data && typeof raw2.data === 'object' ? raw2.data : raw2;
        const arr2 = Array.isArray(candidate?.languages) ? candidate.languages : (Array.isArray(candidate?.supportedLanguages) ? candidate.supportedLanguages : []);
        const list2 = (arr2 || []).map((l: any) => (typeof l === 'string' ? l : (l?.code || l?.value || l?.id || ''))).map((s: string) => String(s || '').trim()).filter(Boolean);
        const seen2 = new Set<string>();
        return list2.filter((x: string) => (seen2.has(x) ? false : (seen2.add(x), true)));
      } catch (e2: any) {
        const status2 = e2?.response?.status;
        if (status2 && status2 !== 404) throw e2;
      }

      // Safe fallback list
      return ['en', 'hi', 'gu'] as string[];
    },
    staleTime: 10 * 60 * 1000,
  });

  // lastSavedSnapshot drives the "Unsaved changes" indicator.
  const [lastSavedSnapshot, setLastSavedSnapshot] = useState<Snapshot>(() => EMPTY_SNAPSHOT);
  const lastSavedHash = useMemo(() => snapshotHash(lastSavedSnapshot), [lastSavedSnapshot]);
  const currentSnapshotRef = useRef<Snapshot>(EMPTY_SNAPSHOT);
  currentSnapshotRef.current = buildSnapshot();
  const hasPendingLanguageChanges = ARTICLE_LANGUAGE_CODES.some((code) => {
    const draft = code === language ? { title, slug, summary, content } : languageDrafts[code];
    const baseline = languageBaselinesRef.current[code];
    return editionFingerprint(draft, languageReviewFields[code])
      !== editionFingerprint(baseline?.draft || EMPTY_LANGUAGE_DRAFT, baseline?.review || EMPTY_LANGUAGE_REVIEW_FIELDS);
  });

  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isPublishing, setIsPublishing] = useState(false);
  const [autosaveFailed, setAutosaveFailed] = useState(false);
  const [autosaveError, setAutosaveError] = useState<string | null>(null);
  const saveKindRef = useRef<'manual'|'autosave'|'publish'>('manual');
  const pendingSaveRef = useRef(false);
  const dirtyRef = useRef(false);
  const [confirmState, setConfirmState] = useState<null | {
    title: string;
    description?: string;
    confirmLabel?: string;
    cancelLabel?: string;
    onConfirm: () => void;
  }>(null);

  function ensureValidSlug(current: string, titleText: string): string {
    return generateArticleSlug({ title: titleText, slug: current });
  }

  function normalizeTagKey(t: string): string {
    return String(t || '').trim().toLowerCase();
  }

  function dedupeTags(list: string[]): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const raw of (Array.isArray(list) ? list : [])) {
      const cleaned = String(raw || '').trim();
      if (!cleaned) continue;
      const key = cleaned;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(cleaned);
    }
    return out;
  }

  function hasTag(tag: string): boolean {
    const key = normalizeTagKey(tag);
    return (tags || []).some((t) => normalizeTagKey(t) === key);
  }

  function setTagsSafe(next: string[]) {
    if (next.some(trendingTopics.isProtectedTag)) {
      toast.error('Use Trending Topics to change topic membership. Association tags cannot be edited here.');
      return;
    }
    setTags(dedupeTags([...tags.filter(trendingTopics.isProtectedTag), ...next]));
  }

  const breakingChecked = useMemo(() => {
    return isBreaking || hasTag('breaking') || String(category || '').trim() === 'breaking';
  }, [isBreaking, category, tags]);

  function toggleGujaratLocationTag(tag: string) {
    const rawTag = String(tag || '').trim();
    if (!rawTag) return;
    if (trendingTopics.isProtectedTag(rawTag)) {
      toast.error('This tag is used by a Trending Topic. Membership changes require the Trending Topics control and Backend validation.');
      return;
    }

    const key = normalizeTagKey(rawTag);
    const prev = Array.isArray(tags) ? tags : [];
    const had = prev.some((t) => normalizeTagKey(t) === key);

    let next = had
      ? prev.filter((t) => normalizeTagKey(t) !== key)
      : dedupeTags([...prev, rawTag]);

    const isDistrict = key.startsWith('district:');
    const isCityTag = key.startsWith('city:');
    const selectingLocation = !had && (isDistrict || isCityTag);

    if (selectingLocation) {
      const hasState = next.some((t) => normalizeTagKey(t) === 'state:gujarat');
      if (!hasState) next = dedupeTags([...next, 'state:gujarat']);
      setState('gujarat');
    }

    const nextDistrictSlugs = new Set<string>();
    const nextCitySlugs = new Set<string>();
    for (const t of next) {
      const k = normalizeTagKey(t);
      if (k.startsWith('district:')) nextDistrictSlugs.add(k.slice('district:'.length));
      if (k.startsWith('city:')) nextCitySlugs.add(k.slice('city:'.length));
    }

    const currentDistrictKey = String(district || '').trim().toLowerCase();
    const currentCityKey = String(city || '').trim().toLowerCase();

    if (!had && isDistrict) {
      setDistrict(key.slice('district:'.length));
    } else if (had && isDistrict) {
      const removed = key.slice('district:'.length);
      if (currentDistrictKey === removed) {
        setDistrict(nextDistrictSlugs.has(currentDistrictKey) ? currentDistrictKey : (nextDistrictSlugs.values().next().value || ''));
      }
    }

    if (!had && isCityTag) {
      setCity(key.slice('city:'.length));
    } else if (had && isCityTag) {
      const removed = key.slice('city:'.length);
      if (currentCityKey === removed) {
        setCity(nextCitySlugs.has(currentCityKey) ? currentCityKey : (nextCitySlugs.values().next().value || ''));
      }
    }

    setTags(next);
  }

  const selectedDistrictSlugs = useMemo(() => {
    const set = new Set<string>();
    for (const t of (tags || [])) {
      const key = normalizeTagKey(t);
      if (key.startsWith('district:')) set.add(key.slice('district:'.length));
    }
    return set;
  }, [tags]);

  const selectedCitySlugs = useMemo(() => {
    const set = new Set<string>();
    for (const t of (tags || [])) {
      const key = normalizeTagKey(t);
      if (key.startsWith('city:')) set.add(key.slice('city:'.length));
    }
    return set;
  }, [tags]);

  // A saved snapshot must not shadow a later authoritative query refresh.
  useEffect(()=> {
    const src = (computedMode === 'edit') ? (data || initialValues) : null;
    // If we just created a draft and stored its id, do not hydrate from server
    // because it can reset/clear fields (requirement: keep form exactly as-is).
    if (src && !initialValues && suppressServerHydration) return;
    if (src) {
      let incomingLanguage: LangCode;
      try {
        incomingLanguage = articleEditionLanguage(src);
      } catch (error) {
        if (!(error instanceof ArticleEditionIdentityError)) throw error;
        setLifecycleMessage(error.message);
        autosavePausedRef.current = true;
        return;
      }
      if (hydratedArticleIdRef.current === src._id
        && (dirtyRef.current || mutationInFlightRef.current || autosavePausedRef.current
          || language !== incomingLanguage)) return;
      hydratedArticleIdRef.current = src._id || effectiveId;
      const dbg = isArticleEditorDebugEnabled();
      if (dbg) {
        console.log('[ArticleForm] hydrate src', {
          id: (src as any)?._id || (src as any)?.id,
          status: (src as any)?.status,
          state: (src as any)?.state,
          publishStatus: (src as any)?.publishStatus,
          isPublished: (src as any)?.isPublished,
          publishedAt: (src as any)?.publishedAt || (src as any)?.publishAt,
          scheduledAt: (src as any)?.scheduledAt || (src as any)?.publishAt,
          language: (src as any)?.language,
          lang: (src as any)?.lang,
          translationGroupId: (src as any)?.translationGroupId,
        });
      }

      setTitle(src.title || '');
      setSlug(src.slug || '');
      setAutoSlug(!src.slug);
      const savedSummary = getArticleDraftFromRecord(src).summary;
      setSummary(savedSummary);
      setAutoSummary(false);
      setContent((src as any).content ?? (src as any).body ?? '');
      // Backward compat: category might be stored as a string OR object.
      // Normalize to string slug/_id only; never store the object.
      const incomingCategory: any = (src as any).category;
      const categorySlug =
        (typeof incomingCategory === 'object' && incomingCategory)
          ? (incomingCategory.slug ?? incomingCategory._id ?? '')
          : (typeof incomingCategory === 'string'
            ? incomingCategory
            : '');

      const normalizedCategory = normalizeArticleCategoryKey(categorySlug);
      setCategory(normalizedCategory || '');
      setEditorialType(normalizedCategory === 'editorial' ? normalizeEditorialType((src as any).editorialType) : 'editorial');
      setYouthPulseTrack(normalizeYouthPulseTrack(
        String((src as any).track ?? (src as any).subCategory ?? (src as any).subcategory ?? (src as any).trackName ?? '')
      ));
      const incomingFaithTopic = normalizedCategory === 'faith-culture' ? src.topic : undefined;
      setFaithTopic(incomingFaithTopic);
      const incomingPulseDialogue = normalizePulseDialogueFormValue((src as any).pulseDialogue);
      const incomingAuthorByline = restoreAuthorByline(src.authorByline);
      setAuthorByline(incomingAuthorByline);
      setPulseDialogue(incomingPulseDialogue);
      const incomingContributor = (src as any).pulseDialogue?.contributor || (src as any).pulseDialogue?.publicContributor || null;
      setSelectedPulseContributor(incomingContributor && typeof incomingContributor === 'object' ? incomingContributor : null);
      setLanguage(incomingLanguage);
      setTranslationGroupId(String((src as any).translationGroupId || ''));
      setTranslationStatus(extractTranslationStatus(src));
      const rawStatus = ((src as any).status ?? (src as any).state ?? (src as any).publishStatus) as any;
      const incomingStatus = (((rawStatus as any) || ((src as any).isPublished ? 'published' : undefined) || 'draft') as any) as 'draft'|'scheduled'|'published';
      setStatus(incomingStatus);
      originalStatusRef.current = incomingStatus;
      setStatusExplicitlyChanged(false);
      const incomingTags = Array.isArray((src as any).tags) ? (src as any).tags : [];
      const normalizedTags = dedupeTags(incomingTags as any);
      setTags(normalizedTags);
      const incomingScheduledAt = (src as any).scheduledAt || (src as any).publishAt || '';
      setScheduledAt(incomingScheduledAt ? new Date(incomingScheduledAt).toISOString().slice(0,16) : '');

      const incomingCategoryKey = String(categorySlug || '').trim();
      const hasBreakingTag0 = (normalizedTags || []).some((t) => normalizeTagKey(t) === 'breaking');
      setIsBreaking(!!(src as any).isBreaking || hasBreakingTag0 || incomingCategoryKey === 'breaking');
      setSpotlightEnabled(!!(src as any).spotlightEnabled);
      setSpotlightPinned(!!(src as any).spotlightPinned);
      setSpotlightPriority(normalizeSpotlightPriority((src as any).spotlightPriority));
      setSpotlightExpiryTime(toDateTimeLocalValue(
        (src as any).spotlightExpiryTime
        || (src as any).spotlightExpiresAt
        || (src as any).spotlightExpiry
        || ''
      ));
      const incomingPublishedAt = src.publishedAt || '';
      setPublishedAt(incomingPublishedAt ? new Date(incomingPublishedAt).toISOString() : '');
      setState(String((src as any).state || ''));
      setDistrict(String((src as any).district || ''));
      setCity(String((src as any).city || ''));
      const incomingSponsored = Boolean(
        (src as any).isSponsored
        ?? (src as any).sponsored
        ?? (src as any).sponsoredArticle?.enabled
        ?? normalizedTags.some((tag) => ['sponsored', 'sponsored-article'].includes(normalizeTagKey(tag)))
      );
      setIsSponsoredArticle(incomingSponsored);
      setSponsorBrandName(String(
        (src as any).sponsorBrandName
        ?? (src as any).sponsorName
        ?? (src as any).brandName
        ?? (src as any).sponsoredArticle?.sponsorBrandName
        ?? ''
      ));
      setSponsorDisclosure(String(
        (src as any).sponsorDisclosure
        ?? (src as any).sponsoredArticle?.sponsorDisclosure
        ?? ''
      ));
      setSponsorCtaText(String(
        (src as any).sponsorCtaText
        ?? (src as any).ctaText
        ?? (src as any).sponsoredArticle?.ctaText
        ?? ''
      ));
      setSponsorCtaUrl(String(
        (src as any).sponsorCtaUrl
        ?? (src as any).ctaUrl
        ?? (src as any).sponsoredArticle?.ctaUrl
        ?? ''
      ));

      const incomingCover = getArticleCoverImage(src);
      const incomingReview = getArticleReviewFieldsFromRecord(src);
      const savedCoverSelection = languageBaselinesRef.current[incomingLanguage]?.review.coverSelection;
      if (committedEditionsRef.current[incomingLanguage] && savedCoverSelection) incomingReview.coverSelection = savedCoverSelection;
      setCoverImage(incomingCover);
      setCoverImageFile(null);
      setCoverUploadOk(false);
      setCoverUploadError(null);

      // Seed "last saved" hash for edit mode.
      try {
        const s = buildSnapshot({
          title: src.title || '',
          slug: src.slug || '',
          summary: savedSummary,
          content: (src as any).content ?? (src as any).body ?? '',
          category: (typeof (src as any).category === 'object' && (src as any).category)
            ? String(((src as any).category.slug ?? (src as any).category._id ?? '') || '')
            : (typeof (src as any).category === 'string' ? (src as any).category : ''),
          editorialType: normalizedCategory === 'editorial' ? normalizeEditorialType((src as any).editorialType) : '',
          faithTopic: incomingFaithTopic,
          pulseDialogue: normalizedCategory === PULSE_DIALOGUE_CATEGORY ? incomingPulseDialogue : { ...EMPTY_PULSE_DIALOGUE_VALUE },
          authorByline: incomingAuthorByline,
          language: incomingLanguage,
          translationGroupId: String((src as any).translationGroupId || ''),
          status: ((((src as any).status as any) || 'draft') as any),
          tags: Array.isArray((src as any).tags) ? (src as any).tags : [],
          coverImage: incomingCover?.url || '',
          coverImagePublicId: incomingCover?.publicId || '',
          coverSelectionRevision: incomingReview.coverSelection?.revision || 0,
          isBreaking: !!(src as any).isBreaking,
          spotlightEnabled: !!(src as any).spotlightEnabled,
          spotlightPinned: !!(src as any).spotlightPinned,
          spotlightPriority: normalizeSpotlightPriority((src as any).spotlightPriority),
          spotlightExpiryTime: toDateTimeLocalValue(
            (src as any).spotlightExpiryTime
            || (src as any).spotlightExpiresAt
            || (src as any).spotlightExpiry
            || ''
          ),
          publishedAt: incomingPublishedAt ? new Date(incomingPublishedAt).toISOString() : '',
          state: String((src as any).state || ''),
          district: String((src as any).district || ''),
          city: String((src as any).city || ''),
          isSponsoredArticle: incomingSponsored,
          sponsorBrandName: String(
            (src as any).sponsorBrandName
            ?? (src as any).sponsorName
            ?? (src as any).brandName
            ?? ''
          ),
          sponsorDisclosure: String((src as any).sponsorDisclosure || ''),
          sponsorCtaText: String((src as any).sponsorCtaText ?? (src as any).ctaText ?? ''),
          sponsorCtaUrl: String((src as any).sponsorCtaUrl ?? (src as any).ctaUrl ?? ''),
        });
        setLastSavedSnapshot(s);
        languageBaselinesRef.current[normalizeLang(s.language)] = {
          draft: { title: s.title, slug: s.slug, summary: s.summary, content: s.content },
          review: incomingReview,
        };
        anchorLanguageRef.current = normalizeLang(s.language);
        setLastSavedAt(Date.now());
      } catch { /* ignore */ }

      // Ensure we have an effective id for subsequent PUT updates.
      const sid: string | null = (src as any)?._id || (src as any)?.id || null;
      if (sid && sid !== effectiveId) setEffectiveId(String(sid));
    }
  }, [initialValues, data, computedMode, saveHydrationVersion]);

  const automaticTranslationMutation = useMutation({
    retry: false,
    mutationFn: async ({ anchorId, sourceId, languages, createdSource }: TranslationGenerationRequest) => {
      const workspace = workspaceVersionRef.current;
      if (createdSource) {
        if (!liveCreationGenerationAccessRef.current) {
          throw new ArticleEditionIdentityError('Creation access could not be verified. The saved source was kept; translation generation was not attempted.');
        }
        if (createdSource !== createdTranslationSourceRef.current || anchorId !== sourceId
          || sourceId !== createdSource.id || committedEditionsRef.current[createdSource.language]?.id !== sourceId) {
          throw new ArticleEditionIdentityError('The created source identity changed. Translation generation is blocked.');
        }
        if (!languages.length || new Set(languages).size !== languages.length
          || languages.some(code => !isLangCode(code) || code === createdSource.language
            || editionIdsRef.current[code] || committedEditionsRef.current[code] || requestedEditionsRef.current.has(code))) {
          throw new ArticleEditionIdentityError('Only the other languages of this newly saved source may be queued. Existing editions will not be regenerated.');
        }
        return { result: await requeueArticleTranslations(sourceId, { languages }), before: null, workspace };
      }
      const editions = await loadVerifiedEditions();
      if (!liveGenerationAccessRef.current) {
        throw new ArticleEditionIdentityError('Manage News access and the Edit news special right are required to generate missing editions.');
      }
      if (anchorId !== editions.anchorId || sourceId !== editions.generationSourceId || editions.generationUnavailableReason) {
        throw new ArticleEditionIdentityError(editions.generationUnavailableReason || 'The canonical source identity changed. Verify the story before generating editions.');
      }
      if (!languages.length || languages.some(code => !editions.missingLanguages?.includes(code)
        || editionIdsRef.current[code] || committedEditionsRef.current[code] || requestedEditionsRef.current.has(code))) {
        throw new ArticleEditionIdentityError('Only verified missing editions may be generated. Existing or previously bound editions will not be overwritten or recreated.');
      }
      if (articleEditionGroupKey({ translationGroupId: currentSnapshotRef.current.translationGroupId }) !== editions.translationGroupId) {
        throw new ArticleEditionIdentityError('The translation group changed. Preserve your edits before generating editions.');
      }
      return { result: await generateMissingArticleTranslations(sourceId, { targetLanguages: languages }), before: editions, workspace };
    },
    onMutate: ({ languages }) => {
      setTranslationJobStatus('translating');
      setTranslationSyncOverrides((prev) => {
        const next: Partial<Record<LangCode, TranslationSyncEntry>> = { ...prev };
        for (const code of languages) next[code] = { state: 'regenerating', detail: 'Translation queued' };
        return next;
      });
    },
    onSuccess: async ({ result, before, workspace }, vars) => {
      const isCurrent = () => workspace === workspaceVersionRef.current
        && (vars.createdSource ? vars.createdSource === createdTranslationSourceRef.current : vars.anchorId === liveEditionAnchorRef.current);
      if (!isCurrent()) {
        toast('Generation was requested for the previous story. Reopen that story to verify its drafts.');
        return;
      }
      vars.languages.forEach(code => requestedEditionsRef.current.add(code));
      setTranslationStatus('translating');
      setTranslationJobStatus('translating');
      const message = `${vars.createdSource ? 'New-story translations' : 'Missing ' + vars.languages.map(code => code.toUpperCase()).join('+') + ' editions'} requested from the saved source. Generated editions are drafts requiring translation review. Your local edits and saved editions were kept.`;
      setGenerationMessage(articleFollowUpWarning(result) || message);
      toast.success(`${vars.createdSource ? 'Translation job queued' : 'Missing-edition generation requested'} for ${vars.languages.map(code => code.toUpperCase()).join('+')}`);
      await qc.invalidateQueries({ queryKey: ['articles'], refetchType: 'none' });
      if (vars.createdSource) return;
      try {
        if (!before || !liveGenerationAccessRef.current) {
          throw new ArticleEditionIdentityError('Current access could not be verified. Reopen the story to review its generated editions.');
        }
        const refreshed = await getArticleTranslationEditions(vars.anchorId);
        if (!isCurrent()) return;
        const initialized = verifyGeneratedEditions(before, refreshed, vars, result);
        if (articleEditionGroupKey({ translationGroupId: currentSnapshotRef.current.translationGroupId }) !== before.translationGroupId) {
          throw new ArticleEditionIdentityError('The workspace group changed during generation. Preserve your edits and review the story.');
        }
        await qc.cancelQueries({ queryKey: ['articles', 'translationEditions', vars.anchorId], exact: true });
        if (!isCurrent()) return;
        if (initialized) {
          const group = refreshed.translationGroupId || '';
          if (effectiveId && currentArticleRecord && vars.anchorId === vars.sourceId) {
            const source = refreshed.rows.find(row => articleCmsId(row) === vars.sourceId)!;
            qc.setQueryData(['articles', 'one', effectiveId], {
              ...currentArticleRecord, translationGroupId: source.translationGroupId, translationKey: source.translationKey,
            });
          }
          setTranslationGroupId(group);
          setLastSavedSnapshot(previous => ({ ...previous, translationGroupId: group }));
        }
        qc.setQueryData(['articles', 'translationEditions', vars.anchorId], refreshed);
      } catch (error: unknown) {
        if (!isCurrent()) return;
        autosavePausedRef.current = true;
        pendingSaveRef.current = false;
        setNeedsLatestRefresh(true);
        const failure = normalizeArticleError(error,
          error instanceof ArticleEditionIdentityError ? error.message : 'Edition verification failed').message;
        setGenerationMessage(`${message} ${failure} Verify again before review. Do not repeat the accepted generation request.`);
      }
    },
    onError: (err: unknown, vars) => {
      if (vars.createdSource ? vars.createdSource !== createdTranslationSourceRef.current : vars.anchorId !== liveEditionAnchorRef.current) {
        toast.error('Generation for the previous story was not confirmed. Reopen it and verify its editions.');
        return;
      }
      setTranslationJobStatus('failed');
      setTranslationSyncOverrides(prev => {
        const next = { ...prev };
        for (const code of vars.languages) next[code] = { state: 'failed', detail: 'Translation not confirmed' };
        return next;
      });
      const failure = normalizeArticleError(err, err instanceof ArticleEditionIdentityError ? err.message : 'Translation generation was not confirmed').message;
      const message = `${failure} Your local edits and acknowledged saves were kept. Verify language editions before retrying.`;
      setGenerationMessage(message);
      toast.error(message);
    },
    onSettled: () => {
      generationInFlightRef.current = false;
    },
  });

  function triggerAutomaticTranslationJob(reason: 'generate' | 'regenerate' | 'save-draft') {
    const source = createdTranslationSourceRef.current;
    if (effectiveId && (!source || source.generationAttempted)) {
      triggerMissingEditionGeneration(reason);
      return;
    }
    const report = (message: string) => {
      setGenerationMessage(message);
      toast.error(message);
    };
    if (generationInFlightRef.current || mutationInFlightRef.current || publishFlowInFlightRef.current) {
      report('Wait for the current save or generation request before generating editions.');
      return;
    }
    if (!liveCreationGenerationAccessRef.current) {
      report('Creation access could not be verified. Translation generation is blocked.');
      return;
    }
    if (needsLatestRefresh || refreshingArticle || createPermissionDeniedRef.current || refreshRequestRef.current || unknownSaveIdentityRef.current) {
      report('Refresh the acknowledged save before generating translations. Your edits are still here.');
      return;
    }
    const languages = translationTargets.filter(code => code !== (source?.language || language) && languageOptions.includes(code));
    if (!languages.length) {
      report('Select at least one translation target.');
      return;
    }
    if (!source) {
      if (reason === 'save-draft') {
        report('The saved source identity could not be verified. Open Draft Desk before generating translations.');
        return;
      }
      explicitCreationGenerationRef.current = true;
      toast('Save Draft will save the source and queue translations.');
      saveDraft();
      return;
    }
    if (source.generationAttempted) {
      report('Translation generation was already attempted. Verify missing editions before any recovery request.');
      return;
    }
    // A retry or unrelated save must not requeue the original creation job.
    source.generationAttempted = true;
    setGenerateTranslationsAfterSave(false);
    generationInFlightRef.current = true;
    automaticTranslationMutation.mutate({ anchorId: source.id, sourceId: source.id, languages, createdSource: source });
  }

  function triggerMissingEditionGeneration(reason: 'generate' | 'regenerate' | 'save-draft', targets = translationTargets) {
    const report = (message: string) => {
      setGenerationMessage(message);
      toast.error(message);
    };
    if (generationInFlightRef.current || mutationInFlightRef.current || publishFlowInFlightRef.current) {
      report('Wait for the current save or generation request before generating editions.');
      return;
    }
    if (!editionAnchorId) {
      report('Save the source article, then verify its missing editions before generating translations.');
      return;
    }
    if (missingGenerationLimitation) {
      report(`Translation generation blocked. ${missingGenerationLimitation}`);
      return;
    }
    const languages = targets.filter(code => verifiedMissingLanguages.includes(code));
    if (!languages.length) {
      if (reason !== 'save-draft') report('No selected edition is verified missing. Existing editions will not be overwritten.');
      return;
    }
    if (languages.some(code => editionIdsRef.current[code] || committedEditionsRef.current[code] || requestedEditionsRef.current.has(code))) {
      report('A selected edition was already bound or requested. Verify its saved state; it will not be recreated.');
      return;
    }
    const sourceId = translationGroupQuery.data?.generationSourceId;
    if (!sourceId) {
      report('The canonical source identity is unverified. Generation is blocked.');
      return;
    }
    generationInFlightRef.current = true;
    automaticTranslationMutation.mutate({ anchorId: editionAnchorId, sourceId, languages });
  }

  const translationGroupIdTrimmed = useMemo(() => String(translationGroupId || '').trim(), [translationGroupId]);
  const currentArticleRecord = useMemo(() => {
    return (computedMode === 'edit') ? (data || initialValues || null) : null;
  }, [computedMode, initialValues, data]);
  const editionAnchorId = currentArticleRecord?._id
    ? articleCmsId({ _id: currentArticleRecord._id, sourceNewsId: currentArticleRecord.sourceNewsId }) : effectiveId;
  const expectedAnchorId = initialEditId
    || (anchorLanguageRef.current && committedEditionsRef.current[anchorLanguageRef.current]?.id) || effectiveId;
  const anchorRecordMatches = !currentArticleRecord || currentArticleRecord._id === expectedAnchorId
    || currentArticleRecord.sourceNewsId === expectedAnchorId;
  const liveEditionAnchorRef = useRef(editionAnchorId);
  liveEditionAnchorRef.current = editionAnchorId;

  const translationGroupQuery = useQuery({
    queryKey: ['articles', 'translationEditions', editionAnchorId],
    queryFn: async () => {
      if (!anchorRecordMatches) throw new ArticleEditionIdentityError('The workspace article identity changed. No edition was selected.');
      if (!editionAnchorId) throw new ArticleEditionIdentityError('Save the source article before verifying language editions.');
      return getArticleTranslationEditions(editionAnchorId);
    },
    enabled: !!editionAnchorId && editorialAccess.canManageNews
      && (!createdTranslationSourceRef.current || createdTranslationSourceRef.current.generationAttempted),
    staleTime: 60 * 1000,
    retry: false,
  });

  function editionIdentityMismatch(editions: ArticleTranslationEditions): string | null {
    if (!anchorRecordMatches || editions.anchorId !== editionAnchorId || editions.anchorId !== liveEditionAnchorRef.current) {
      return 'The article workspace changed. No language edition was selected.';
    }
    const anchor = editions.rows.find(row => articleCmsId(row) === editions.anchorId);
    if (!anchor) return 'The current CMS edition could not be verified. No edition was selected.';
    try {
      if (currentArticleRecord && articleEditionGroupKey(currentArticleRecord) !== articleEditionGroupKey(anchor)) {
        return 'The translation group changed. Reopen the story after preserving your unsaved edits.';
      }
      const expectedLanguage = currentArticleRecord ? articleEditionLanguage(currentArticleRecord) : anchorLanguageRef.current;
      if (expectedLanguage && anchor.lang !== expectedLanguage) {
        return 'The source language identity changed. Your edits will not be applied to a different edition.';
      }
      if ([currentArticleRecord?.sourceArticleId, currentArticleRecord?.translationMeta?.sourceArticleId]
        .some(value => value != null && value !== editions.canonicalSourceId)) {
        return 'The canonical source identity changed or could not be verified. Your edits are kept; Founder review is required.';
      }
    } catch (error) {
      if (!(error instanceof ArticleEditionIdentityError)) throw error;
      return error.message;
    }
    for (const row of editions.rows) {
      const code = row.lang;
      if (!isLangCode(code)) return 'Invalid language edition identity.';
      const boundId = editionIdsRef.current[code] || committedEditionsRef.current[code]?.id;
      if (boundId && boundId !== articleCmsId(row)) {
        return 'A language edition ID changed. Your edits were kept and will not be applied to a different article.';
      }
    }
    return null;
  }

  async function loadVerifiedEditions(): Promise<ArticleTranslationEditions> {
    if (!editorialAccess.canManageNews) throw new ArticleEditionIdentityError('Manage News access is required to verify linked language editions.');
    if (!anchorRecordMatches) throw new ArticleEditionIdentityError('The workspace article identity changed. No edition was selected.');
    if (!editionAnchorId) throw new ArticleEditionIdentityError('Save the source article before verifying language editions.');
    const editions = await getArticleTranslationEditions(editionAnchorId);
    const mismatch = editionIdentityMismatch(editions);
    if (mismatch) throw new ArticleEditionIdentityError(mismatch);
    return editions;
  }

  const editionIdentityError = translationGroupQuery.error
    || (translationGroupQuery.data && editionIdentityMismatch(translationGroupQuery.data));
  const verifiedEditionRows = editorialAccess.canManageNews && !editionIdentityError
    ? translationGroupQuery.data?.rows : undefined;
  const verifiedMissingLanguages = editorialAccess.canManageNews && !editionIdentityError
    ? translationGroupQuery.data?.missingLanguages || [] : [];
  useEffect(() => {
    if (!verifiedEditionRows || !translationGroupQuery.data) return;
    const storedGroup = String(currentArticleRecord?.translationGroupId || '');
    const verifiedGroup = translationGroupQuery.data.translationGroupId || '';
    if (translationGroupId !== storedGroup || translationGroupId === verifiedGroup) return;
    setTranslationGroupId(verifiedGroup);
    setLastSavedSnapshot(previous => ({ ...previous, translationGroupId: verifiedGroup }));
  }, [verifiedEditionRows, translationGroupQuery.data, currentArticleRecord, translationGroupId]);
  const missingGenerationLimitation = !canGenerateMissingEditions
    ? 'Manage News access and the Edit news special right are required to generate missing editions.'
    : editionIdentityError ? UNVERIFIED_EDITION_MESSAGE
      : translationGroupQuery.data?.generationUnavailableReason
        || (!translationGroupQuery.data?.generationSourceId ? 'The canonical source identity is unverified. Verify language editions before generation.' : null);
  const isNewStoryTranslationWorkflow = !effectiveId
    || !!createdTranslationSourceRef.current && !createdTranslationSourceRef.current.generationAttempted;
  const canGenerateTranslations = isNewStoryTranslationWorkflow ? canGenerateNewStoryTranslations : canGenerateMissingEditions;
  const automaticGenerationLimitation = isNewStoryTranslationWorkflow
    ? canGenerateNewStoryTranslations ? null : editorialAccess.reason
    : missingGenerationLimitation;
  const canonicalSourceId = translationGroupQuery.data?.canonicalSourceId || translationGroupQuery.data?.generationSourceId;
  const generationSourceLanguage = isNewStoryTranslationWorkflow ? createdTranslationSourceRef.current?.language || language
    : verifiedEditionRows?.find(row => articleCmsId(row) === canonicalSourceId)?.lang;
  const translationGroupPayload = useMemo(() => {
    return verifiedEditionRows?.find(row => articleCmsId(row) === editionAnchorId) || null;
  }, [verifiedEditionRows, editionAnchorId]);

  const translationSourceArticle = useMemo(() => {
    return verifiedEditionRows?.find(row => articleCmsId(row) === canonicalSourceId)
      || extractSourceArticle(translationGroupPayload, currentArticleRecord);
  }, [verifiedEditionRows, canonicalSourceId, translationGroupPayload, currentArticleRecord]);

  const translationSourceLanguage = useMemo<LangCode | null>(() => {
    if (isLangCode(generationSourceLanguage)) return generationSourceLanguage;
    const explicit = extractSourceLanguage(translationGroupPayload, currentArticleRecord, translationSourceArticle);
    if (explicit) return explicit;

    if (currentArticleRecord && (currentArticleRecord as any)?.translations && typeof (currentArticleRecord as any)?.translations === 'object') {
      return normalizeArticleLanguageCode(currentArticleRecord.lang || currentArticleRecord.language
        || currentArticleRecord.translationMeta?.targetLanguage || currentArticleRecord.originalLang) || language;
    }

    if (translationSourceArticle) {
      return normalizeLang((translationSourceArticle as any)?.lang ?? (translationSourceArticle as any)?.language ?? 'en');
    }

    return null;
  }, [generationSourceLanguage, translationGroupPayload, currentArticleRecord, translationSourceArticle, language]);

  const currentArticleLanguage = useMemo<LangCode>(() => {
    if (currentArticleRecord) {
      return normalizeArticleLanguageCode(currentArticleRecord.lang || currentArticleRecord.language
        || currentArticleRecord.translationMeta?.targetLanguage || currentArticleRecord.originalLang) || language;
    }
    return anchorLanguageRef.current || normalizeLang(language);
  }, [currentArticleRecord, language]);

  const translationVariants = useMemo(() => {
    const map: Record<LangCode, (Article & { __isSource: boolean }) | null> = { en: null, hi: null, gu: null };
    for (const row of verifiedEditionRows || []) {
      const code = row.lang;
      if (!isLangCode(code)) continue;
      const committed = committedEditionsRef.current[code];
      const baseline = languageBaselinesRef.current[code];
      map[code] = {
        ...row,
        ...(committed?.id === articleCmsId(row) && baseline ? baseline.draft : {}),
        __isSource: translationSourceLanguage === code,
      };
    }
    return map;
  }, [verifiedEditionRows, translationSourceLanguage, saveHydrationVersion]);

  const faithTopicReadOnly = useMemo(() => {
    const active = translationVariants[language];
    const activeId = active ? articleCmsId(active) : language === currentArticleLanguage ? editionAnchorId : null;
    if (!activeId) return false;
    const sourceId = String(translationSourceArticle?.sourceNewsId || translationSourceArticle?._id || translationSourceArticle?.id || '').trim();
    if (sourceId) return sourceId !== activeId;
    // Only explicit Backend source metadata can make an edition's topic read-only.
    const sourceLanguage = extractSourceLanguage(translationGroupPayload, currentArticleRecord, translationSourceArticle);
    return !!sourceLanguage && sourceLanguage !== language;
  }, [translationVariants, language, currentArticleRecord, currentArticleLanguage, editionAnchorId, translationSourceArticle, translationGroupPayload]);

  useEffect(() => {
    if (faithTopicReadOnly && category === 'faith-culture') {
      setFaithTopic(lastSavedSnapshot.category === 'faith-culture' ? lastSavedSnapshot.faithTopic : undefined);
    }
  }, [faithTopicReadOnly, category, lastSavedSnapshot.category, lastSavedSnapshot.faithTopic]);

  function buildFaithTopicPayload(newArticle = !effectiveId): Pick<Article, 'topic'> {
    if (category !== 'faith-culture') return {};
    if (!newArticle && (faithTopicReadOnly || (
      lastSavedSnapshot.category === 'faith-culture' && faithTopic === lastSavedSnapshot.faithTopic
    ))) return {};
    if (isFaithCultureTopic(faithTopic)) return { topic: faithTopic };
    if (!newArticle && faithTopic === null) return { topic: null };
    return {};
  }

  const linkedVersionCodes = useMemo(() => {
    return (['en', 'hi', 'gu'] as const).filter((code) => !!translationVariants[code]);
  }, [translationVariants]);

  useEffect(() => {
    setLanguageDrafts((prev) => {
      const next = { ...prev };
      for (const code of ARTICLE_LANGUAGE_CODES) {
        const variant = translationVariants[code];
        if (variant && !editionIdsRef.current[code]) editionIdsRef.current[code] = articleCmsId(variant);
        if (variant && !languageBaselinesRef.current[code]) {
          languageBaselinesRef.current[code] = { draft: getArticleDraftFromRecord(variant), review: getArticleReviewFieldsFromRecord(variant) };
        }
        if (variant && !hasAnyLanguageDraftContent(next[code])) {
          next[code] = getArticleDraftFromRecord(variant);
        }
      }
      next[language] = { title, slug, summary, content };
      return next;
    });
    setLanguageReviewFields((prev) => {
      const next = { ...prev };
      for (const code of ARTICLE_LANGUAGE_CODES) {
        const variant = translationVariants[code];
        if (!variant) continue;
        const current = next[code] || { ...EMPTY_LANGUAGE_REVIEW_FIELDS };
        if (!current.imageAltText && !current.seoTitle && !current.metaDescription && !current.coverSelection) {
          next[code] = getArticleReviewFieldsFromRecord(variant);
        }
      }
      return next;
    });
  }, [translationVariants, language, title, slug, summary, content]);

  const isMasterArticle = useMemo(() => {
    return !!verifiedEditionRows && !!canonicalSourceId && canonicalSourceId === editionAnchorId;
  }, [verifiedEditionRows, canonicalSourceId, editionAnchorId]);

  const translationSyncStatuses = useMemo<Record<LangCode, TranslationSyncEntry>>(() => {
    const base = { en: null, hi: null, gu: null } as Record<LangCode, TranslationSyncEntry | null>;

    for (const code of ['en', 'hi', 'gu'] as const) {
      if (translationSyncOverrides[code] && !translationVariants[code]) {
        base[code] = translationSyncOverrides[code] || null;
        continue;
      }

      if (translationSourceLanguage === code && translationVariants[code]) {
        base[code] = { state: 'source', detail: 'Master article' };
        continue;
      }

      if (translationVariants[code]) {
        base[code] = { state: 'synced', detail: 'Linked version ready' };
        continue;
      }

      base[code] = { state: 'needs-refresh', detail: verifiedMissingLanguages.includes(code) ? 'Missing (verified)' : 'Edition identity unverified' };
    }

    return base as Record<LangCode, TranslationSyncEntry>;
  }, [translationSyncOverrides, translationSourceLanguage, translationVariants, verifiedMissingLanguages]);

  useEffect(() => {
    setTranslationSyncOverrides({});
  }, [effectiveId, translationGroupIdTrimmed, translationSourceLanguage]);

  const groupStatus = useMemo(() => {
    const variants = Object.values(translationVariants).filter(Boolean) as any[];
    if (variants.some((v) => getVariantStatus(v) === 'published')) return 'Published';
    if (variants.some((v) => getVariantStatus(v) === 'scheduled')) return 'Scheduled';
    if (variants.length > 0) return 'Draft';
    return null;
  }, [translationVariants]);

  const existingSlugs = useMemo(()=> new Set<string>([]), []);
  useEffect(() => {
    let cancelled = false;
    if (autoSlug) {
      if (title.trim()) void uniqueSlug(title, existingSlugs).then((value) => { if (!cancelled) setSlug(value); });
      else setSlug('');
    }
    return () => { cancelled = true; };
  }, [title, autoSlug, existingSlugs]);
  useEffect(()=> { setReadingSeconds(readingTimeSec(content)); }, [content]);

  const languageOptions = useMemo(() => {
    // Hard rule for Option A+ multilingual publishing.
    return ['en', 'hi', 'gu'] as string[];
  }, []);

  useEffect(() => {
    setTranslationTargets(ARTICLE_LANGUAGE_CODES.filter((code) => code !== language && languageOptions.includes(code)));
  }, [language, languageOptions]);

  const languageLabel = (code: string) => {
    const c = (code || '').toLowerCase();
    if (c === 'en') return 'English';
    if (c === 'hi') return 'Hindi';
    if (c === 'gu') return 'Gujarati';
    return (code || '').toUpperCase();
  };

  const categoryValidForPublish = useMemo(() => {
    const v = String(category || '').trim();
    if (!v) return false;
    return isAllowedArticleCategoryKey(v);
  }, [category]);

  const languageValidForPublish = useMemo(() => {
    return !!language && languageOptions.includes(language);
  }, [language, languageOptions]);

  async function runSlugAvailabilityCheck(slugToCheck: string): Promise<boolean> {
    const s = (slugToCheck || '').trim();
    if (!s) {
      setSlugCheck({ status: 'idle' });
      return false;
    }

    const seq = ++slugCheckSeqRef.current;
    setSlugCheck({ status: 'checking', checkedSlug: s });

    try {
      const editions = effectiveId && editorialAccess.canManageNews ? await loadVerifiedEditions() : null;
      const selected = editions?.rows.find(row => row.lang === language);
      if (editions && !selected) throw new ArticleEditionIdentityError(UNVERIFIED_EDITION_MESSAGE);
      const res = await checkSlugAvailability({ slug: s, excludeId: selected ? articleCmsId(selected) : undefined,
        edition: selected, language, canonicalSourceId: editions?.canonicalSourceId });
      if (slugCheckSeqRef.current !== seq || liveEditionAnchorRef.current !== editionAnchorId ||
          currentSnapshotRef.current.language !== language || currentSnapshotRef.current.slug.trim() !== s) return false;

      if (res.available) {
        setSlugCheck({ status: 'available', checkedSlug: s });
        return true;
      }

      setSlugCheck({
        status: 'taken',
        checkedSlug: s,
        message: res.reason || 'Slug already exists',
        suggestions: buildSlugSuggestions(s, 3),
      });
      return false;
    } catch (err: any) {
      if (slugCheckSeqRef.current !== seq || liveEditionAnchorRef.current !== editionAnchorId ||
          currentSnapshotRef.current.language !== language) return false;
      if (err instanceof ArticleEditionIdentityError) {
        setLifecycleMessage(err.message);
        setNeedsLatestRefresh(true);
      }
      const n = normalizeError(err, 'Failed to check slug');
      setSlugCheck({ status: 'error', checkedSlug: s, message: n.message, suggestions: buildSlugSuggestions(s, 3) });
      return false;
    }
  }

  function generateSummary(titleText: string, contentText: string): string {
    const t = (titleText || '').trim();
    const c = stripHtmlToText(contentText || '').trim();
    // If there's no content yet, synthesize a 2–3 line summary from the title in chosen language
    if (!c && t) {
      const base = t.replace(/\s+/g, ' ');
      if (language === 'gu') {
        // Gujarati localized template
        const s1 = `આ લેખ ${base} વિષયને આવરી લે છે.`;
        const s2 = `તેમાં મુખ્ય તથ્યો, પરિસ્થિતિ અને આગળ શું ધ્યાનમાં રાખવું તે જણાવે છે.`;
        const s3 = `આનો અર્થ અને મહત્વ સમજવા માટે આગળ વાંચો.`;
        const combinedGu = `${s1} ${s2} ${s3}`;
        return combinedGu.length > 300 ? combinedGu.slice(0, 297) + '…' : combinedGu;
      } else if (language === 'hi') {
        // Hindi template (simple neutral tone)
        const s1 = `यह लेख ${base} विषय को कवर करता है.`;
        const s2 = `इसमें मुख्य तथ्य, संदर्भ और आगे क्या देखना है बताया गया है.`;
        const s3 = `इसके अर्थ और महत्व को समझने के लिए आगे पढ़ें.`;
        const combinedHi = `${s1} ${s2} ${s3}`;
        return combinedHi.length > 300 ? combinedHi.slice(0, 297) + '…' : combinedHi;
      } else {
        const s1 = `This story covers ${base}.`;
        const s2 = `It outlines key facts, context, and what to look for next.`;
        const s3 = `Read on to understand what it means and why it matters.`;
        const combined = `${s1} ${s2} ${s3}`;
        return combined.length > 300 ? combined.slice(0, 297) + '…' : combined;
      }
    }
    const tLow = t.toLowerCase();
    const sentences = (c || t).replace(/\n+/g,' ').split(/(?<=[.?!])\s+/).filter(Boolean);
    const filtered = sentences.filter(s => s.toLowerCase().trim() !== tLow);
    const take = filtered.slice(0,2).join(' ');
    const words = take.split(/\s+/).filter(Boolean);
    const targetCount = Math.min(Math.max(25, words.length), 45);
    const summary = words.slice(0,targetCount).join(' ');
    return summary.length > 300 ? summary.slice(0,297) + '…' : summary;
  }

  useEffect(()=> {
    if (autoSummary) setSummary(generateSummary(title, content));
  }, [title, content, autoSummary]);

  function toggleSummaryAuto(enabled: boolean) {
    if (enabled && summary.trim() && !window.confirm('Replace the current summary with an automatically generated one?')) return;
    setAutoSummary(enabled);
  }

  function editSummary(value: string) {
    setAutoSummary(false);
    setSummary(value);
  }

  const lastSubmitRef = useRef<null | {
    statusToSend: 'draft'|'scheduled'|'published';
    safeSlug: string;
    wasNew: boolean;
    category: string;
    faithTopic?: string | null;
    authorByline: AuthorByline;
    snapshot: Snapshot;
    wasPublished: boolean;
  }>(null);

  async function refreshLatestPreservingEdits() {
    const targetId = mutationTargetIdRef.current || effectiveId;
    const permissionsOnly = !targetId && createPermissionDeniedRef.current && !unknownSaveIdentityRef.current;
    if (refreshRequestRef.current || refreshingArticle) return;
    if (!targetId && !permissionsOnly) {
      toast.error('The saved article identity is not verified. Preserve your edits and review Draft Desk; do not create another copy.');
      return;
    }
    const workspace = workspaceVersionRef.current;
    const request = Symbol();
    refreshRequestRef.current = request;
    const current = () => workspaceVersionRef.current === workspace && refreshRequestRef.current === request;
    setRefreshingArticle(true);
    try {
      if (permissionsOnly) {
        const permissions = await editorialAccess.refreshPermissions();
        if (!current()) return;
        if (!permissions.canCreateNews) {
          setLifecycleMessage('Creation is not currently authorized. Your edits are kept. Request Founder approval, then refresh permissions again.');
          return;
        }
        createPermissionDeniedRef.current = false;
        setNeedsLatestRefresh(false);
        setLifecycleMessage('Creation permission verified. Your edits are kept. Select Save Draft to retry explicitly.');
        return;
      }
      if (!targetId) throw new Error('No saved article identity is available for verification.');
      const latest = editorialAccess.canManageNews ? await getArticle(targetId) : await getOwnDraft(targetId);
      if (!current()) return;
      if (articleCmsId(latest) !== targetId) throw new ArticleEditionIdentityError('The refreshed article identity did not match. Your edits were kept.');
      if (editorialAccess.canManageNews) qc.setQueryData(['articles', 'one', targetId], latest);
      if (latest.status === 'draft' || latest.status === 'scheduled' || latest.status === 'published') {
        originalStatusRef.current = latest.status;
        setStatus(latest.status);
        setStatusExplicitlyChanged(false);
      }
      setPublishedAt('publishedAt' in latest ? latest.publishedAt || '' : '');
      setNeedsLatestRefresh(false);
    } catch (error: unknown) {
      if (!current()) return;
      setNeedsLatestRefresh(true);
      const message = normalizeArticleError(error, permissionsOnly
        ? 'Could not refresh creation permissions; your edits are still here'
        : 'Could not refresh the latest article; your edits are still here').message;
      setLifecycleMessage(message);
      toast.error(message);
    } finally {
      if (refreshRequestRef.current === request) {
        refreshRequestRef.current = null;
        if (workspaceVersionRef.current === workspace) setRefreshingArticle(false);
      }
    }
  }

  const mutation = useMutation({
    mutationKey: ['articles', 'lifecycle'],
    retry: false,
    // desiredStatusOverride lets callers force a specific status (e.g., Publish)
    mutationFn: async (desiredStatusOverride?: 'draft'|'scheduled'|'published') => {
      if (generationInFlightRef.current) throw new Error('Wait for translation generation before saving or publishing.');
      if (unknownSaveIdentityRef.current) throw new ArticleEditionIdentityError('The saved article identity is uncertain. Review Draft Desk before creating or publishing another article.');
      if (createPermissionDeniedRef.current || refreshRequestRef.current) {
        throw new Error('Finish verifying the latest permissions or saved state before retrying. Your edits are kept.');
      }
      if (!effectiveId && !liveCreationGenerationAccessRef.current) {
        throw new Error('Create News permission is required. Your unsaved edits are kept.');
      }
      const submittedWorkspace = workspaceVersionRef.current;
      mutationInFlightRef.current = true;
      mutationTargetIdRef.current = effectiveId;
      const submittedSnapshot = buildSnapshot();
      const submittedTopics = trendingTopics.snapshotChanges();
      const topicsChanged = Object.keys(submittedTopics).length > 0;
      if (topicsChanged && !trendingTopics.access.canEdit) {
        throw new TopicMembershipSaveError('Manage News access and the Edit news special right are required to save Trending Topics.', null);
      }
      const wasPublished = originalStatusRef.current === 'published';
      if (desiredStatusOverride === 'published' && !editorialAccess.canPublish) {
        throw new Error('An effective Founder-granted Publish News right is required.');
      }
      if (category !== PULSE_DIALOGUE_CATEGORY && authorByline.enabled && authorPhotoUploadPending) {
        throw new AuthorBylineValidationError('Please wait for the author photo upload to finish.');
      }
      if (inlineImageUploadPending || /data-np-inline-image-uploading/i.test(content)) {
        throw new Error('Please wait for the image upload to finish.');
      }

      // Ensure we never send an empty/invalid slug on publish/save.
      const safeSlug = ensureValidSlug(slug, title);
      const currentLanguageDrafts: Record<LangCode, ArticleLanguageDraft> = {
        ...languageDrafts,
        [language]: { title, slug, summary, content },
      };
      const verifiedEditions = effectiveId && editorialAccess.canManageNews ? await loadVerifiedEditions() : null;
      if (verifiedEditions && (translationGroupId || null) !== verifiedEditions.translationGroupId) {
        throw new ArticleEditionIdentityError('The translation group changed. Keep the original group and preserve your edits before reopening the story.');
      }
      const isNewSource = !effectiveId && !Object.keys(committedEditionsRef.current).length;
      if (isNewSource && translationGroupId.trim()) {
        throw new ArticleEditionIdentityError('Creating an edition in a supplied translation group is blocked until the Backend contract is confirmed. Leave the group empty for a new story.');
      }
      let createdSourceId: string | null = null;
      const targetIdFor = (code: LangCode): string | null => {
        const variant = verifiedEditions?.rows.find(row => row.lang === code);
        if (variant) return articleCmsId(variant);
        if (createdSourceId && code === language) return createdSourceId;
        if (!editorialAccess.canManageNews && code === anchorLanguageRef.current) {
          const committed = committedEditionsRef.current[code];
          if (committed?.id === effectiveId) return committed.id;
        }
        return null;
      };
      const activeTargetId = targetIdFor(language);
      if (effectiveId && !activeTargetId) throw new ArticleEditionIdentityError(UNVERIFIED_EDITION_MESSAGE);
      mutationTargetIdRef.current = activeTargetId;
      const hasEditionChanges = (code: LangCode) => {
        const baseline = languageBaselinesRef.current[code];
        return editionFingerprint(currentLanguageDrafts[code], languageReviewFields[code])
          !== editionFingerprint(baseline?.draft || EMPTY_LANGUAGE_DRAFT, baseline?.review || EMPTY_LANGUAGE_REVIEW_FIELDS);
      };
      if (desiredStatusOverride === 'published' && ARTICLE_LANGUAGE_CODES.some((code) =>
        code !== language && hasAnyLanguageDraftContent(currentLanguageDrafts[code]) && hasEditionChanges(code))) {
        throw new Error('Save the edited language drafts before publishing. Unsaved editions have not been submitted.');
      }
      const saveAllLanguageDrafts = saveKindRef.current === 'manual' && desiredStatusOverride !== 'published'
        && !wasPublished;
      let translationGroupIdForSave = (translationGroupId || '').trim()
        || (!effectiveId && saveAllLanguageDrafts ? createTranslationGroupId(title || slug || summary || 'article') : '');
      const ordinaryTags = tags.filter((tag) => !trendingTopics.isProtectedTag(tag));
      const ordinaryTagsChanged = JSON.stringify(ordinaryTags)
        !== JSON.stringify(lastSavedSnapshot.tags.filter((tag) => !trendingTopics.isProtectedTag(tag)));
      const tagMetadataChanged = ordinaryTagsChanged || isSponsoredArticle !== lastSavedSnapshot.isSponsoredArticle;
      if (effectiveId && tagMetadataChanged
        && (!trendingTopics.access.canRead || !trendingTopics.query.isSuccess || trendingTopics.query.isFetching)) {
        throw new TopicMembershipSaveError('Article tags were not saved. Load Trending Topics successfully before changing tags so existing memberships can be preserved.', null);
      }
      let associationTags = tags.filter(trendingTopics.isProtectedTag);
      if (activeTargetId && tagMetadataChanged && editorialAccess.canManageNews) {
        const latest = await getArticle(activeTargetId);
        associationTags = (latest.tags || []).filter(trendingTopics.isProtectedTag);
      }

      async function saveSelectedTopics(savedId: string | null) {
        if (!topicsChanged) return;
        if (!savedId) {
          setNeedsLatestRefresh(true);
          throw new TopicMembershipSaveError('The article save returned no CMS News ID. Reload before retrying; do not create another draft. Trending Topics were not changed.', null);
        }
        try {
          const warning = await trendingTopics.saveChanges(savedId, submittedTopics);
          if (warning) toast(warning);
        } catch (error: unknown) {
          if (error instanceof TopicMembershipSaveError) {
            throw new TopicMembershipSaveError(`The article was saved, but not all Trending Topic changes were confirmed. ${error.message}`, error.cause);
          }
          throw error;
        }
      }

      type PublicArticleStatus = 'draft' | 'scheduled' | 'published';
      const trimOrUndef = (v: string) => {
        const t = (v || '').trim();
        return t ? t : undefined;
      };

      const buildCoverPayload = (code: LangCode, isCreatingEdition = false) => {
        const selection = languageReviewFields[code].coverSelection;
        const coverChanged = selection && selection.revision !== languageBaselinesRef.current[code]?.review.coverSelection?.revision;
        if (!isCreatingEdition && !coverChanged) return {};
        if (!isCreatingEdition && selection?.image === null) {
          if (!editorialAccess.isFounder) throw new ArticleEditionIdentityError('Only Founder can remove an existing cover image.');
          if (getVariantStatus(verifiedEditions?.rows.find(row => row.lang === code)) !== 'published') {
            throw new ArticleEditionIdentityError('Cover removal is available only for existing published articles. The stored cover was kept.');
          }
          return { removeCoverImage: true as const };
        }
        const coverUrl = trimOrUndef(isCreatingEdition ? coverImageUrl : selection?.image?.url || '');
        const coverPid = trimOrUndef(isCreatingEdition ? coverImagePublicId : selection?.image?.publicId || '');
        return {
          imageUrl: coverUrl,
          coverImageUrl: coverUrl,
          coverImage: coverUrl ? { url: coverUrl, publicId: coverPid ?? (isCreatingEdition ? undefined : null) } : undefined,
        };
      };

      const buildPublicPayload = (opts: { status?: PublicArticleStatus; language?: LangCode; draft?: ArticleLanguageDraft; newArticle?: boolean; authorAlreadySaved?: boolean }): {
        title: string;
        slug: string;
        summary: string;
        description: string;
        content: string;
        category?: string;
        postType?: string;
        editorialType?: EditorialType;
        topic?: string | null;
        track?: string;
        trackName?: string;
        subCategory?: string;
        subcategory?: string;
        isFounder?: boolean;
        status?: PublicArticleStatus;
        language: 'en'|'hi'|'gu';
        lang: 'en'|'hi'|'gu';
        translationGroupId?: string;
        imageAltText?: string;
        imageAlt?: string;
        seoTitle?: string;
        metaTitle?: string;
        metaDescription?: string;
        publishAt?: string;
        scheduledAt?: string;
        isBreaking: boolean;
        spotlightEnabled: boolean;
        spotlightPinned: boolean;
        spotlightPriority: SpotlightPriority;
        spotlightExpiryTime?: string;
        spotlightExpiresAt?: string;
        state?: string;
        district?: string;
        city?: string;
        geo?: {
          state?: string;
          district?: string;
          city?: string;
        };
        imageUrl?: string;
        coverImageUrl?: string;
        coverImage?: { url: string; publicId?: string | null };
        removeCoverImage?: true;
        pulseDialogue?: ReturnType<typeof buildPulseDialoguePayload>;
        authorByline?: AuthorBylineRequest;
        tags?: string[];
        isSponsored?: boolean;
        sponsored?: boolean;
        sponsorBrandName?: string;
        sponsorName?: string;
        sponsorDisclosure?: string;
        sponsorCtaText?: string;
        sponsorCtaUrl?: string;
        ctaText?: string;
        ctaUrl?: string;
        sponsoredArticle?: {
          enabled: boolean;
          sponsorBrandName?: string;
          sponsorDisclosure?: string;
          ctaText?: string;
          ctaUrl?: string;
        };
      } => {
        const draft = opts.draft || { title, slug, summary, content };
        const draftSlug = ensureValidSlug(draft.slug, draft.title);
        const langToSend = opts.language || language;
        const reviewFields = languageReviewFields[langToSend] || EMPTY_LANGUAGE_REVIEW_FIELDS;
        const imageAltToSend = trimOrUndef(reviewFields.imageAltText);
        const seoTitleToSend = trimOrUndef(reviewFields.seoTitle);
        const metaDescriptionToSend = trimOrUndef(reviewFields.metaDescription);
        const categoryKeyRaw = (category || '').trim();
        const categoryKey = normalizeArticleCategoryKey(categoryKeyRaw);
        const scheduledAtToSend = opts.status === 'scheduled'
          ? (() => {
            const raw = String(scheduledAt || '').trim();
            if (!raw) return undefined;
            const d = new Date(raw);
            return Number.isFinite(d.getTime()) ? d.toISOString() : undefined;
          })()
          : undefined;

        const isViralVideo = String(categoryKey) === 'viral-videos';
        const isFounderEditorial = categoryKey === 'editorial' && userRole === 'founder' && opts.status === 'published';

        const isCreatingEdition = opts.newArticle || !effectiveId;
        const storedGroupId = verifiedEditions?.rows.find(row => row.lang === langToSend)?.translationGroupId;
        const groupIdToSend = isCreatingEdition ? translationGroupIdForSave
          : storedGroupId && articleEditionGroupKey({ translationGroupId: storedGroupId }) === storedGroupId ? storedGroupId : undefined;
        const youthTrack = categoryKey === 'youth-pulse' ? normalizeYouthPulseTrack(youthPulseTrack) : '';
        const pulseDialoguePayload = categoryKey === PULSE_DIALOGUE_CATEGORY ? buildPulseDialoguePayload(pulseDialogue) : undefined;
        const authorPayload = categoryKey !== PULSE_DIALOGUE_CATEGORY && !opts.authorAlreadySaved
          ? buildAuthorBylinePayload(authorByline, opts.newArticle || !effectiveId ? undefined : lastSavedSnapshot.authorByline)
          : undefined;
        const spotlightPriorityToSend = normalizeSpotlightPriority(spotlightPriority);
        const spotlightExpiryIso = toIsoDateTime(spotlightExpiryTime);

        const geoState = trimOrUndef(state);
        const geoDistrict = trimOrUndef(district);
        const geoCity = trimOrUndef(city);
        const geo = (geoState || geoDistrict || geoCity)
          ? { state: geoState, district: geoDistrict, city: geoCity }
          : undefined;
        const normalizedTags = (() => {
          const baseTags = ordinaryTags;
          if (!isSponsoredArticle) {
            return [...baseTags.filter((tag) => {
              const key = normalizeTagKey(tag);
              return key !== 'sponsored' && key !== 'sponsored-article';
            }), ...associationTags];
          }
          return dedupeTags([...baseTags, 'sponsored', 'sponsored-article', ...associationTags]);
        })();
        const sponsorBrand = trimOrUndef(sponsorBrandName);
        const sponsorDisclosureText = trimOrUndef(sponsorDisclosure);
        const sponsorCtaLabel = trimOrUndef(sponsorCtaText);
        const sponsorCtaLink = trimOrUndef(sponsorCtaUrl);
        return {
          title: draft.title,
          slug: draftSlug,
          summary: draft.summary,
          description: draft.summary,
          content: draft.content,
          category: categoryKey || undefined,
          editorialType: categoryKey === 'editorial' ? editorialType : undefined,
          // Existing linked drafts inherit topic changes from their source, not secondary updates.
          ...(opts.language && !opts.newArticle ? {} : buildFaithTopicPayload(opts.newArticle || !effectiveId)),
          track: youthTrack || undefined,
          trackName: youthTrack ? YOUTH_PULSE_TRACK_LABELS[youthTrack] : undefined,
          subCategory: youthTrack || undefined,
          subcategory: youthTrack || undefined,
          postType: isViralVideo ? 'video' : undefined,
          isFounder: isFounderEditorial ? true : undefined,
          ...(opts.status ? { status: opts.status } : {}),
          language: (langToSend as any) as 'en'|'hi'|'gu',
          lang: (langToSend as any) as 'en'|'hi'|'gu',
          translationGroupId: groupIdToSend || undefined,
          imageAltText: imageAltToSend,
          imageAlt: imageAltToSend,
          seoTitle: seoTitleToSend,
          metaTitle: seoTitleToSend,
          metaDescription: metaDescriptionToSend,
          publishAt: scheduledAtToSend,
          scheduledAt: scheduledAtToSend,
          isBreaking,
          spotlightEnabled,
          spotlightPinned: spotlightEnabled ? spotlightPinned : false,
          spotlightPriority: spotlightPriorityToSend,
          spotlightExpiryTime: spotlightExpiryIso,
          spotlightExpiresAt: spotlightExpiryIso,
          state: trimOrUndef(state),
          district: trimOrUndef(district),
          city: trimOrUndef(city),
          geo,
          ...buildCoverPayload(langToSend, isCreatingEdition),
          pulseDialogue: pulseDialoguePayload,
          ...(authorPayload ? { authorByline: authorPayload } : {}),
          // Unchanged tags and existing linked editions must not overwrite logical-story membership.
          ...(!effectiveId || opts.newArticle || (!opts.language && tagMetadataChanged) ? { tags: normalizedTags } : {}),
          isSponsored: isSponsoredArticle ? true : undefined,
          sponsored: isSponsoredArticle ? true : undefined,
          sponsorBrandName: sponsorBrand,
          sponsorName: sponsorBrand,
          sponsorDisclosure: sponsorDisclosureText,
          sponsorCtaText: sponsorCtaLabel,
          sponsorCtaUrl: sponsorCtaLink,
          ctaText: sponsorCtaLabel,
          ctaUrl: sponsorCtaLink,
          sponsoredArticle: isSponsoredArticle
            ? {
                enabled: true,
                sponsorBrandName: sponsorBrand,
                sponsorDisclosure: sponsorDisclosureText,
                ctaText: sponsorCtaLabel,
                ctaUrl: sponsorCtaLink,
              }
            : undefined,
        };
      };

      const categoryKeyRaw = (category || '').trim();
      const categoryKey = normalizeArticleCategoryKey(categoryKeyRaw);
      const categoryAllowed = !categoryKeyRaw || !!categoryKey;
      const committedLanguages: LangCode[] = [];
      let activeWritePerformed = false;
      const previousActiveDraft = languageBaselinesRef.current[language]?.draft;
      const sourceContentChanged = !previousActiveDraft || (['title', 'summary', 'content'] as const).some((key) =>
        currentLanguageDrafts[language][key] !== previousActiveDraft[key]);
      const editedOtherLanguages = ARTICLE_LANGUAGE_CODES.some((code) => code !== language && hasEditionChanges(code));
      let step = `${language.toUpperCase()} save`;
      const submittedSignature = snapshotHash({
        ...submittedSnapshot, slug: safeSlug, translationGroupId: translationGroupIdForSave,
      }) + JSON.stringify(languageReviewFields[language]);

      async function persistEdition(code: LangCode, payload: Partial<Article> & { removeCoverImage?: true }, signature: string) {
        step = `${code.toUpperCase()} save`;
        if (submittedWorkspace !== workspaceVersionRef.current
          || effectiveId && editionAnchorId !== liveEditionAnchorRef.current) {
          throw new ArticleEditionIdentityError('The article workspace changed. Remaining saves were not attempted.');
        }
        const targetId = targetIdFor(code);
        if (!targetId && (!isNewSource || createdSourceId || code !== language)) {
          throw new ArticleEditionIdentityError(UNVERIFIED_EDITION_MESSAGE);
        }
        const previous = committedEditionsRef.current[code];
        if (previous && previous.id === targetId && previous.signature === signature) {
          committedLanguages.push(code);
          return previous.result;
        }
        const submittedReview = { ...languageReviewFields[code] };
        const selectedImage = submittedReview.coverSelection?.image;
        const submittedCover = payload.coverImage;
        const coverSelectionSubmitted = selectedImage === null
          ? payload.removeCoverImage === true
          : !!selectedImage && !!submittedCover && typeof submittedCover === 'object'
            && submittedCover.url === trimOrUndef(selectedImage.url)
            && (submittedCover.publicId ?? null) === (trimOrUndef(selectedImage.publicId || '') ?? null);
        if (!coverSelectionSubmitted) {
          submittedReview.coverSelection = languageBaselinesRef.current[code]?.review.coverSelection;
        }
        let result: ArticleMutationResponse;
        try {
          result = targetId ? await updateArticle(targetId, payload) : await createArticle(payload);
        } catch (error: unknown) {
          if (!targetId && error instanceof ArticleSaveProgressError && submittedWorkspace === workspaceVersionRef.current) {
            unknownSaveIdentityRef.current = true;
            setNeedsLatestRefresh(true);
          }
          throw error;
        }
        if (submittedWorkspace !== workspaceVersionRef.current) {
          throw new ArticleSaveProgressError(
            `${code.toUpperCase()} save committed for the previous workspace. Open that source in Draft Desk to verify it. No edition identity was attached to the current story, and remaining steps were not attempted.`, null,
          );
        }
        if (code === language) activeWritePerformed = true;
        committedLanguages.push(code);
        const savedArticle = result.article || result.data?.article;
        let savedId: string;
        try {
          savedId = targetId || createdArticleCmsId(savedArticle, {
            language: code, translationGroupId: translationGroupIdForSave || null,
          });
          if (!targetId) {
            const groups = new Set<string | null>();
            for (const receipt of [result.article, result.data?.article]) {
              if (!receipt) continue;
              if (createdArticleCmsId(receipt, { language: code, translationGroupId: translationGroupIdForSave || null }) !== savedId) {
                throw new ArticleEditionIdentityError('The creation acknowledgement contains conflicting CMS source IDs.');
              }
              if (receipt.translationGroupId !== undefined || receipt.translationKey) groups.add(articleEditionGroupKey(receipt));
            }
            if (groups.size > 1) throw new ArticleEditionIdentityError('The creation acknowledgement contains conflicting source groups.');
            const acknowledgedGroup = groups.values().next().value || translationGroupIdForSave || null;
            if (result.translationGroupId !== undefined
              && articleEditionGroupKey({ translationGroupId: result.translationGroupId }) !== acknowledgedGroup) {
              throw new ArticleEditionIdentityError('The creation acknowledgement contains a conflicting source group.');
            }
            if (acknowledgedGroup) {
              if (acknowledgedGroup !== translationGroupIdForSave) {
                signature = snapshotHash({ ...submittedSnapshot, slug: safeSlug, translationGroupId: acknowledgedGroup })
                  + JSON.stringify(languageReviewFields[code]);
              }
              translationGroupIdForSave = acknowledgedGroup;
              if (lastSubmitRef.current) lastSubmitRef.current.snapshot = {
                ...lastSubmitRef.current.snapshot, translationGroupId: acknowledgedGroup,
              };
            }
          }
        } catch (error: unknown) {
          if (!(error instanceof ArticleEditionIdentityError)) throw error;
          unknownSaveIdentityRef.current = true;
          setNeedsLatestRefresh(true);
          throw new ArticleSaveProgressError(
            `${code.toUpperCase()} save committed but its source identity could not be verified. ${error.message} Open Draft Desk to locate it; do not create another draft.`, null,
          );
        }
        committedEditionsRef.current[code] = { id: savedId, signature, result };
        editionIdsRef.current[code] = savedId;
        languageBaselinesRef.current[code] = {
          draft: { ...currentLanguageDrafts[code], slug: payload.slug || currentLanguageDrafts[code].slug },
          review: submittedReview,
        };
        if (translationGroupIdForSave) setTranslationGroupId(translationGroupIdForSave);
        if (code === language) {
          mutationTargetIdRef.current = savedId;
          if (!effectiveId) {
            createdSourceId = savedId;
            anchorLanguageRef.current = code;
            createdTranslationSourceRef.current = { id: savedId, language: code, generationAttempted: false };
            setEffectiveId(savedId);
            setSuppressServerHydration(true);
            if (mode === 'create') {
              const url = new URL(window.location.href);
              url.searchParams.set('id', savedId);
              window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
            }
          }
          setLastSavedSnapshot({ ...submittedSnapshot, slug: safeSlug, translationGroupId: translationGroupIdForSave });
          setLastSavedAt(Date.now());
        }
        setSaveHydrationVersion((version) => version + 1);
        const followUp = articleFollowUpWarning(result);
        if (followUp) {
          setNeedsLatestRefresh(true);
          throw new ArticleSaveProgressError(`${code.toUpperCase()} save committed. ${followUp} Remaining steps were not attempted.`, null);
        }
        return result;
      }

      async function withSaveProgress<T>(operation: () => Promise<T>): Promise<T> {
        try {
          return await operation();
        } catch (error: unknown) {
          if (error instanceof ArticleSaveProgressError || !committedLanguages.length) throw error;
          const failure = error instanceof TopicMembershipSaveError
            ? error.message : normalizeArticleError(error, error instanceof ArticleEditionIdentityError ? error.message : `${step} failed`).message;
          throw new ArticleSaveProgressError(
            `${committedLanguages.map((code) => code.toUpperCase()).join(', ')} saved. ${step} did not complete. ${failure} Successful writes were not rolled back and will not be replayed unchanged.`,
            error instanceof TopicMembershipSaveError ? error.cause : error,
          );
        }
      }

      // Production CMS contract:
      // The Backend validates the requested edition, then resolves and publishes its canonical group.
      if (!onSubmit && desiredStatusOverride === 'published') {
        if (!title.trim()) throw new Error('Title required to publish');
        if (!categoryKey) throw new Error('Category required to publish');
        if (!content.trim()) throw new Error('Content required to publish');
        if (!categoryAllowed) throw new Error('Category is not allowed');
        const canonicalSource = verifiedEditions?.rows.find(row => articleCmsId(row) === verifiedEditions.canonicalSourceId);
        if (verifiedEditions && !canonicalSource) {
          throw new ArticleEditionIdentityError('The canonical source identity is unverified. Publication was not attempted; preserve your edits for Founder review.');
        }

        return withSaveProgress(async () => {
          const draftPayload = buildPublicPayload({
            status: activeTargetId ? undefined : 'draft',
            language: language !== currentArticleLanguage ? language : undefined,
            newArticle: !activeTargetId,
          });
          lastSubmitRef.current = { statusToSend: 'published', safeSlug, wasNew: !activeTargetId, category, faithTopic: submittedSnapshot.faithTopic, authorByline, snapshot: submittedSnapshot, wasPublished };
          if (!activeTargetId || dirtyRef.current) await persistEdition(language, draftPayload, submittedSignature);
          const idToPublish = targetIdFor(language);
          if (!idToPublish) throw new Error('Missing CMS News ID before publication.');
          mutationTargetIdRef.current = idToPublish;
          step = 'Trending Topics';
          await saveSelectedTopics(idToPublish);
          step = 'Publication';
          if (verifiedEditions && canonicalSource) {
            const latest = await loadVerifiedEditions();
            const publishSourceId = articleCmsId(canonicalSource);
            const latestSource = latest.rows.find(row => articleCmsId(row) === publishSourceId);
            if (latest.canonicalSourceId !== publishSourceId || latest.translationGroupId !== verifiedEditions.translationGroupId
              || !latestSource || latestSource.lang !== canonicalSource.lang
              || articleEditionGroupKey(latestSource) !== articleEditionGroupKey(canonicalSource)
              || !latest.rows.some(row => row.lang === language && articleCmsId(row) === idToPublish)) {
              throw new ArticleEditionIdentityError('The canonical source or selected edition identity changed. Publication was not attempted; preserve your edits for Founder review.');
            }
          } else {
            const createdSource = createdTranslationSourceRef.current;
            if (!createdSource || createdSource.id !== idToPublish || createdSource.language !== language
              || committedEditionsRef.current[language]?.id !== createdSource.id) {
              throw new ArticleEditionIdentityError('The canonical source identity is unverified. Publication was not attempted; preserve your edits for Founder review.');
            }
          }
          if (submittedWorkspace !== workspaceVersionRef.current
            || effectiveId && editionAnchorId !== liveEditionAnchorRef.current) {
            throw new ArticleEditionIdentityError('The article workspace changed. Publication was not attempted.');
          }
          if (!livePublishAccessRef.current) {
            throw new Error('Publication is no longer authorized or enabled. Your saved edits were kept.');
          }
          const published = await publishArticle(idToPublish);
          return { ...published, __npCreatedId: idToPublish };
        });
      }

      // Compute safe status to send:
      // - Autosave NEVER changes status (hard rule)
      // - New items => draft
      // - Existing items => preserve backend status unless the user explicitly changes it AND this is a manual save
      // - If override provided (e.g., publish), use it explicitly
      let statusToSend: PublicArticleStatus;
      if (saveKindRef.current === 'autosave') {
        const orig = originalStatusRef.current === 'unknown' ? (status || 'draft') : originalStatusRef.current;
        statusToSend = orig as PublicArticleStatus;
      } else if (desiredStatusOverride) {
        statusToSend = desiredStatusOverride;
      } else if (!activeTargetId) {
        statusToSend = 'draft';
      } else {
        const orig = originalStatusRef.current === 'unknown' ? (status || 'draft') : originalStatusRef.current;
        // Only allow status changes if user explicitly modified the status control.
        statusToSend = statusExplicitlyChanged && orig !== 'published' ? status : (orig as PublicArticleStatus);
      }

      lastSubmitRef.current = { statusToSend, safeSlug, wasNew: !activeTargetId, category, faithTopic: submittedSnapshot.faithTopic, authorByline, snapshot: submittedSnapshot, wasPublished };

      logArticleEditorDebug('submit', {
        kind: saveKindRef.current,
        targetArticleId: effectiveId,
        route: effectiveId ? `/admin-api/articles/${encodeURIComponent(effectiveId)}` : '/admin-api/articles',
        desiredStatusOverride,
        originalStatus: originalStatusRef.current,
        statusState: status,
        statusExplicitlyChanged,
        statusToSend,
        scheduledAt,
        publishedAt,
        language,
        translationGroupId,
      });

      const body = buildPublicPayload({
        status: !activeTargetId ? 'draft'
          : saveKindRef.current === 'manual' && statusExplicitlyChanged && !wasPublished && statusToSend !== 'published'
            ? statusToSend : undefined,
        language: language !== currentArticleLanguage ? language : undefined,
        newArticle: !activeTargetId,
      });
      if (body.status === 'scheduled' && !editorialAccess.canSchedule) throw new Error('Only Founder may schedule news.');

      logArticleEditorDebug('payload', {
        targetArticleId: effectiveId,
        route: effectiveId ? `/admin-api/articles/${encodeURIComponent(effectiveId)}` : '/admin-api/articles',
        slug: body.slug,
        status: body.status,
        publishedAt: (body as any).publishedAt,
        publishAt: (body as any).publishAt,
        scheduledAt: (body as any).scheduledAt,
        language: body.language,
        lang: body.lang,
        translationGroupId: body.translationGroupId,
        imageUrl: body.imageUrl,
        coverImageUrl: body.coverImageUrl,
        coverImage: body.coverImage,
        relatedArticleIds: getRelatedArticleIds(body),
        payloadKeys: Object.keys(body).sort(),
      });
      if (!title.trim()) throw new Error('Title required');
      if (isSponsoredArticle && !String(sponsorBrandName || '').trim()) {
        throw new Error('Sponsor / Brand Name required for Sponsored Article');
      }
      if (isSponsoredArticle && !String(sponsorDisclosure || '').trim()) {
        throw new Error('Sponsor Disclosure required for Sponsored Article');
      }
      if ((String(sponsorCtaText || '').trim() && !String(sponsorCtaUrl || '').trim()) || (!String(sponsorCtaText || '').trim() && String(sponsorCtaUrl || '').trim())) {
        throw new Error('CTA Text and CTA URL should be filled together');
      }
      if ((statusToSend === 'published' || desiredStatusOverride === 'published') && !categoryKey) {
        throw new Error('Category required to publish');
      }
      if ((statusToSend === 'published' || desiredStatusOverride === 'published') && !content.trim()) {
        throw new Error('Content required to publish');
      }
      if ((statusToSend === 'published' || desiredStatusOverride === 'published') && !categoryAllowed) {
        throw new Error('Category is not allowed');
      }
      return withSaveProgress(async () => {
        const savedResult = onSubmit ? await onSubmit(body) : await persistEdition(language, body, submittedSignature);
        const activeSavedId = targetIdFor(language);
        if (!onSubmit && saveAllLanguageDrafts && translationGroupIdForSave) {
          for (const code of ARTICLE_LANGUAGE_CODES) {
            if (code === language) continue;
            const draft = currentLanguageDrafts[code];
            if (!hasEditionChanges(code)) continue;
            if (!draft.title.trim()) throw new Error(`${code.toUpperCase()} title is required to save its edited draft.`);
            const targetId = targetIdFor(code);
            const review = languageReviewFields[code];
            const draftPayload = targetId ? {
              title: draft.title, slug: ensureValidSlug(draft.slug, draft.title),
              summary: draft.summary, description: draft.summary, content: draft.content,
              imageAltText: review.imageAltText, imageAlt: review.imageAltText,
              seoTitle: review.seoTitle, metaTitle: review.seoTitle, metaDescription: review.metaDescription,
              ...buildCoverPayload(code),
            } : buildPublicPayload({ status: 'draft', language: code, draft, newArticle: true });
            await persistEdition(code, draftPayload, editionFingerprint(draft, review));
          }
        }
        step = 'Trending Topics';
        await saveSelectedTopics(activeSavedId);
        return {
          ...savedResult, translationGroupId: translationGroupIdForSave, __npTopicMembershipChanged: topicsChanged,
          __npGenerateTranslations: activeWritePerformed && sourceContentChanged && !editedOtherLanguages
            && (createdTranslationSourceRef.current
              ? language === createdTranslationSourceRef.current.language
              : !translationSourceLanguage || language === translationSourceLanguage),
        };
      });
    },
    onSuccess: async (result: any) => {
      const explicitlyGenerate = explicitCreationGenerationRef.current;
      explicitCreationGenerationRef.current = false;
      const raw = result as any;
      let saved = (raw?.article) || (raw?.data?.article) || (raw?.data && typeof raw.data === 'object' ? raw.data : raw);
      const returnedId = mutationTargetIdRef.current || raw?.__npCreatedId || (saved?._id ? articleCmsId(saved) : saved?.id);
      if (saveKindRef.current === 'publish' && saved?._id && articleCmsId(saved) !== returnedId) saved = null;
      if (editorialAccess.canManageNews && saved?._id && articleCmsId(saved) === returnedId) {
        qc.setQueryData(['articles', 'one', String(returnedId)], saved);
      }
      let refreshFailed = false;
      if (returnedId && editorialAccess.canManageNews
        && (saveKindRef.current === 'publish' || lastSubmitRef.current?.wasPublished || raw?.__npTopicMembershipChanged)) {
        try {
          const latest = await getArticle(String(returnedId));
          if (articleCmsId(latest) !== String(returnedId)) throw new ArticleEditionIdentityError('The saved article could not be verified.');
          saved = latest;
          qc.setQueryData(['articles', 'one', String(returnedId)], saved);
          setNeedsLatestRefresh(false);
        } catch {
          refreshFailed = true;
          autosavePausedRef.current = true;
          setNeedsLatestRefresh(true);
          const message = 'The change was saved, but the latest article could not be loaded. Refresh the saved state; do not repeat the action.';
          setLifecycleMessage(message);
          toast.error(message);
        }
      }
      const warning = articleFollowUpWarning(result);
      if (warning) {
        toast(warning);
        setLifecycleMessage(warning);
        autosavePausedRef.current = true;
        setNeedsLatestRefresh(true);
        pendingSaveRef.current = false;
      }

      logArticleEditorDebug('saved', {
        id: saved?._id || saved?.id,
        status: saved?.status,
        state: saved?.state,
        publishStatus: saved?.publishStatus,
        scheduledAt: saved?.scheduledAt || saved?.publishAt,
        publishedAt: saved?.publishedAt,
        language: saved?.language,
        lang: saved?.lang,
        slug: saved?.slug,
        imageUrl: saved?.imageUrl,
        coverImageUrl: saved?.coverImageUrl,
        coverImage: saved?.coverImage,
        relatedArticleIds: getRelatedArticleIds(saved),
      });
      setTranslationStatus(extractTranslationStatus(saved));
      const savedGroupId = lastSubmitRef.current?.wasNew
        ? String(saved?.translationGroupId || raw?.translationGroupId || '')
        : lastSubmitRef.current?.snapshot.translationGroupId || '';
      const savedId: string | null =
        (returnedId ||
          effectiveId ||
          raw?.__npCreatedId ||
          raw?.data?.__npCreatedId ||
          saved?._id ||
          saved?.id ||
          raw?._id ||
          null);
      const safeSlug = lastSubmitRef.current?.safeSlug || ensureValidSlug(slug, title);
      const savedStatus = saved?.status;
      const authoritativeStatus = savedStatus === 'draft' || savedStatus === 'scheduled' || savedStatus === 'published'
        ? savedStatus : saveKindRef.current === 'publish' ? 'published'
          : originalStatusRef.current === 'unknown' ? status : originalStatusRef.current;
      const savedPublishedAt = typeof saved?.publishedAt === 'string' ? saved.publishedAt : publishedAt;
      const wasNew = lastSubmitRef.current?.wasNew ?? (!effectiveId);
      const syncResults: Partial<Record<LangCode, string>> | undefined = Array.isArray(raw?.publishedLanguages)
        ? Object.fromEntries(raw.publishedLanguages.filter(isLangCode).map((code: LangCode) => [code, 'Published']))
        : undefined;

      // Persist id after create so subsequent saves update (PUT) instead of creating duplicates.
      if (!effectiveId && savedId) {
        setEffectiveId(String(savedId));
        // Critical: keep the current in-memory form values; don't refetch and overwrite.
        setSuppressServerHydration(true);

        if (mode === 'create') {
          try {
            const u = new URL(window.location.href);
            u.searchParams.set('id', String(savedId));
            window.history.replaceState(window.history.state, '', `${u.pathname}${u.search}${u.hash}`);
          } catch {}
        }
      }

      // Keep local state aligned with what we just saved.
      if (safeSlug && safeSlug !== slug && currentSnapshotRef.current.slug === lastSubmitRef.current?.snapshot.slug) {
        setSlug(safeSlug);
        setAutoSlug(false);
      }
      setStatus(authoritativeStatus);
      originalStatusRef.current = authoritativeStatus;
      setStatusExplicitlyChanged(false);
      setPublishedAt(savedPublishedAt);

      if (savedGroupId && savedGroupId !== translationGroupId) {
        setTranslationGroupId(savedGroupId);
      }

      if (saveKindRef.current === 'publish' && savedId) {
        logArticleEditorDebug('publish target confirmation', {
          targetArticleId: String(savedId),
          route: `/admin-api/articles/${encodeURIComponent(String(savedId))}/publish`,
          slug: safeSlug,
          language,
          translationGroupId: savedGroupId || translationGroupId || undefined,
          relatedArticleIds: getRelatedArticleIds(saved),
          note: 'Backend owns whole-story publication and publication chronology.',
        });
      }

      const submitted = lastSubmitRef.current?.snapshot || buildSnapshot();
      const editsAfterSubmit = snapshotHash(currentSnapshotRef.current) !== snapshotHash(submitted);
      const savedSnapshot: Snapshot = {
        ...submitted,
        tags: Array.isArray(saved?.tags) ? saved.tags : submitted.tags,
        slug: safeSlug,
        status: authoritativeStatus,
        category: lastSubmitRef.current?.category ?? category,
        faithTopic: lastSubmitRef.current?.faithTopic,
        translationGroupId: savedGroupId || translationGroupId,
        authorByline: restoreAuthorByline(saved?.authorByline ?? lastSubmitRef.current?.authorByline ?? authorByline),
        publishedAt: savedPublishedAt,
      };
      if (!editsAfterSubmit) setTags(savedSnapshot.tags);
      setLastSavedSnapshot(savedSnapshot);
      setLastSavedAt(Date.now());

      // Successful save clears autosave error state.
      if (saveKindRef.current === 'autosave') {
        setAutosaveFailed(false);
        setAutosaveError(null);
      }

      try {
        await refreshArticleQueries(qc, false);
      } catch {
        refreshFailed = true;
        const message = 'The change was saved, but the article list could not be refreshed. Refresh the list; do not repeat the action.';
        setLifecycleMessage(message);
        toast.error(message);
      }
      mutationInFlightRef.current = false;
      dirtyRef.current = editsAfterSubmit || snapshotHash(currentSnapshotRef.current) !== snapshotHash(savedSnapshot)
        || trendingTopics.hasPendingChanges();
      setSaveHydrationVersion((version) => version + 1);
      if (refreshFailed || warning) pendingSaveRef.current = false;
      else setLifecycleMessage(null);

      // Avoid noisy toasts for autosave.
      if (saveKindRef.current === 'publish') {
        const publicOrigin = ((import.meta.env as any).VITE_PUBLIC_SITE_ORIGIN || 'https://www.newspulse.co.in').toString().replace(/\/+$/, '');
        const publicPath = `/story/${encodeURIComponent(safeSlug)}`;
        const viewUrl = `${publicOrigin}${publicPath}`;

        setPublishSuccess({
          viewUrl,
          slug: safeSlug,
          id: savedId,
          syncResults,
        });
        return;
      } else if (saveKindRef.current !== 'autosave') {
        toast.success(lastSubmitRef.current?.wasPublished ? 'Article updated' : wasNew ? 'Draft saved' : 'Draft updated');
        if (!refreshFailed && !warning && raw?.__npGenerateTranslations !== false
          && (generateTranslationsAfterSave || explicitlyGenerate) && authoritativeStatus !== 'published') triggerAutomaticTranslationJob('save-draft');
      }

      onDone();
    },
    onError: async (err: unknown) => {
      explicitCreationGenerationRef.current = false;
      const n = err instanceof ArticleSaveProgressError
        ? { ...normalizeArticleError(err.cause, err.message), message: err.message }
        : err instanceof TopicMembershipSaveError
        ? { ...normalizeError(err.cause, err.message), message: err.message }
        : normalizeArticleError(err, err instanceof AuthorBylineValidationError || err instanceof ArticleEditionIdentityError ? err.message : 'Save failed');
      console.error('[ArticleForm] mutation error', { status: n.status, code: n.code });
      pendingSaveRef.current = false;
      autosavePausedRef.current = true;
      setLifecycleMessage(n.message);
      if (n.status === 403 && !effectiveId && !mutationTargetIdRef.current
        && !unknownSaveIdentityRef.current && Object.keys(committedEditionsRef.current).length === 0) {
        createPermissionDeniedRef.current = true;
      }
      if (n.status === 403 || err instanceof ArticleSaveProgressError) setNeedsLatestRefresh(true);

      if (saveKindRef.current === 'autosave') {
        setAutosaveFailed(true);
        setAutosaveError(n.message);
      } else {
        toast.error(n.message);
      }
      if ((n.status === 409 || err instanceof TopicMembershipSaveError) && mutationTargetIdRef.current) {
        setNeedsLatestRefresh(true);
        await refreshLatestPreservingEdits();
        try {
          await refreshArticleQueries(qc, false);
        } catch {
          toast.error('The latest article list could not be loaded. Refresh it before another lifecycle action.');
        }
      }
    },
    onSettled: () => {
      mutationInFlightRef.current = false;
      publishFlowInFlightRef.current = false;
      if (saveKindRef.current === 'publish') setIsPublishing(false);
      if (saveKindRef.current === 'manual') setIsSaving(false);
    },
  });

  useEffect(() => {
    if (mutation.isPending || !pendingSaveRef.current || generationInFlightRef.current) return;
    pendingSaveRef.current = false;
    if (!mutation.isSuccess || autosavePausedRef.current || needsLatestRefresh || refreshingArticle
      || currentArticleRecord?.status === 'deleted'
      || (snapshotHash(currentSnapshotRef.current) === lastSavedHash && !hasPendingLanguageChanges && !trendingTopics.hasPendingChanges())) return;
    saveKindRef.current = 'autosave';
    mutationInFlightRef.current = true;
    mutation.mutate(undefined);
  }, [mutation.isPending, mutation.isSuccess, mutation.mutate, automaticTranslationMutation.isPending, needsLatestRefresh, refreshingArticle, currentArticleRecord?.status, lastSavedHash, hasPendingLanguageChanges, trendingTopics.isDirty]);

  function saveDraft(){
    if (createPermissionDeniedRef.current || refreshRequestRef.current) {
      toast.error('Finish verifying the latest permissions or saved state before retrying. Your edits are kept.');
      return;
    }
    if (generationInFlightRef.current) {
      toast.error('Wait for translation generation before saving. Your edits are still here.');
      return;
    }
    if (needsLatestRefresh || refreshingArticle || unknownSaveIdentityRef.current || currentArticleRecord?.status === 'deleted') return;
    if (mutationInFlightRef.current || mutation.isPending) {
      if (saveKindRef.current !== 'publish' && lastSubmitRef.current
        && (snapshotHash(currentSnapshotRef.current) !== snapshotHash(lastSubmitRef.current.snapshot)
          || trendingTopics.hasPendingChanges())) pendingSaveRef.current = true;
    } else {
      // Create mode: force draft persist.
      // Edit mode: no override so live stays live.
      saveKindRef.current = 'manual';
      autosavePausedRef.current = false;
      mutationInFlightRef.current = true;
      setIsSaving(true);
      mutation.mutate(computedMode === 'create' ? 'draft' : undefined);
    }
  }
  function handlePublish(){
    if (!editorialAccess.canPublish || status === 'published') {
      toast.error(status === 'published' ? 'Use Save Update for a published article.' : 'An effective Founder-granted Publish News right is required.');
      return;
    }
    if (!publishEnabled) {
      console.warn('Publish is disabled in this environment');
      toast.error('Publishing temporarily disabled');
      return;
    }
    if (!mutationInFlightRef.current && !mutation.isPending && !generationInFlightRef.current && !needsLatestRefresh) {
      // Publish is the only place that sets status: 'published'.
      pendingSaveRef.current = false;
      saveKindRef.current = 'publish';
      autosavePausedRef.current = false;
      mutationInFlightRef.current = true;
      setIsPublishing(true);
      mutation.mutate('published');
    } else {
      // Don't interrupt an in-flight save; queue a publish is not supported.
      toast.error('Please wait for the current save to finish');
    }
  }

  // Upload cover image immediately when selected so the article stores a usable URL.
  async function uploadSelectedCover(file: File) {
    if (!coverUploadEnabled) {
      setCoverImage(null);
      setCoverImageFile(null);
      setCoverUploadOk(false);
      setCoverUploadError(coverUploadStatusText || 'Cover image upload is unavailable.');
      return;
    }

    const uploadLanguage = language;
    const uploadInput = beginCoverInput(uploadLanguage, true);
    const previousCover = coverImage;
    setCoverUploadOk(false);
    setCoverUploadError(null);
    setCoverImage(null);
    try {
      const res = await uploadCoverImage(file);
      if (uploadInput.workspace !== workspaceVersionRef.current) {
        toast.error('The image upload finished for a previous workspace. It was not applied to this story.');
        return;
      }
      if (coverInputsRef.current[uploadLanguage] !== uploadInput) {
        toast.error('A newer cover choice was made for this edition. The earlier upload was not applied.');
        return;
      }
      logArticleEditorDebug('cover upload result', {
        url: res.url,
        publicId: res.publicId,
        width: res.width,
        height: res.height,
        bytes: res.bytes,
        format: res.format,
      });
      rememberCoverSelection({ url: res.url, publicId: res.publicId || undefined }, uploadLanguage, uploadInput);
      if (!mutationTargetIdRef.current || currentSnapshotRef.current.language === uploadLanguage) {
        setCoverImageFile(null);
        setCoverUploadOk(true);
      }
      toast.success('Image uploaded');
    } catch (err: any) {
      const n = normalizeError(err, 'Cover image upload failed');
      if (uploadInput.workspace === workspaceVersionRef.current && coverInputsRef.current[uploadLanguage] === uploadInput
        && (!mutationTargetIdRef.current || currentSnapshotRef.current.language === uploadLanguage)) {
        setCoverImage(mutationTargetIdRef.current ? previousCover : null);
        setCoverImageFile(null);
        setCoverUploadOk(false);
        setCoverUploadError(n.message);
      }
      toast.error(n.message);
    } finally {
      uploadInput.uploading = false;
      refreshCoverUploadState();
    }
  }

  function refreshCoverUploadState() {
    setIsUploadingCover(Object.values(coverInputsRef.current).some(input =>
      input != null && input.workspace === workspaceVersionRef.current && input.uploading));
  }

  function beginCoverInput(code: LangCode, uploading: boolean): ArticleCoverInput {
    const input = { revision: ++coverSelectionRevisionRef.current, workspace: workspaceVersionRef.current, uploading };
    coverInputsRef.current[code] = input;
    refreshCoverUploadState();
    return input;
  }

  function rememberCoverSelection(image: ArticleCoverImage | null, code = language, input = beginCoverInput(code, false)) {
    if (mutationTargetIdRef.current || mutationInFlightRef.current) {
      setLanguageReviewFields(previous => ({
        ...previous, [code]: { ...previous[code], coverSelection: { revision: input.revision, image } },
      }));
      if (mutationTargetIdRef.current && currentSnapshotRef.current.language !== code) return;
    }
    setCoverImage(image);
  }

  function chooseCoverFromMediaLibrary(asset: MediaLibraryAsset) {
    rememberCoverSelection({ url: asset.url });
    setCoverImageFile(null);
    setCoverUploadError(null);
    setCoverUploadOk(true);
    setCoverMediaLibraryOpen(false);
    toast.success('Cover image selected from Media Library');
  }

  function createLinkedTranslation(target: LangCode) {
    if (mutationInFlightRef.current || publishFlowInFlightRef.current || generationInFlightRef.current) {
      toast.error('Wait for the current save before opening a translation.');
      return;
    }
    const variant = translationVariants[target];
    if (!variant) {
      triggerMissingEditionGeneration('generate', [target]);
      return;
    }
    navigate(`/admin/articles/${encodeURIComponent(articleCmsId(variant))}/edit`);
  }
  useEffect(()=> {
    if (autoSaveRef.current !== null) clearInterval(autoSaveRef.current);
    autoSaveRef.current = window.setInterval(()=> {
      // UX-only improvement: autosave only when dirty.
      if (!dirtyRef.current) return;
      if (autosavePausedRef.current || mutationInFlightRef.current || generationInFlightRef.current) return;
      // Prevent duplicate drafts: do not autosave-create before the first manual Save Draft.
      if (!effectiveId) return;
      if (!title.trim()) return;
      if (mutation.isPending) return;
      saveKindRef.current = 'autosave';
      mutationInFlightRef.current = true;
      mutation.mutate(undefined);
    }, 30000);
    return ()=> { if (autoSaveRef.current !== null) clearInterval(autoSaveRef.current); };
  }, [effectiveId, title, slug, summary, content, coverImageUrl, coverImagePublicId, category, editorialType, youthPulseTrack, faithTopic, faithTopicReadOnly, pulseDialogue, authorByline, language, translationGroupId, status, tags, scheduledAt, isBreaking, spotlightPriority, publishedAt, state, district, city, isSponsoredArticle, sponsorBrandName, sponsorDisclosure, sponsorCtaText, sponsorCtaUrl, mutation.isPending, trendingTopics.changes]);

  async function runLanguageCheck(l: 'en'|'hi'|'gu') { try { const res = await verifyLanguage(contentPlain || title, l); setLangIssues(prev => ({ ...prev, [l]: res.issues })); } catch {} }
  async function runReadability(){ try { const res = await readability(contentPlain || title, language); setReadabilityGrade(res.grade); setReadingSeconds(res.readingTimeSec); } catch {} }

  const requiredForPublishOk = useMemo(() => {
    const okTitle = (title || '').trim().length > 0;
    const okCategory = String(category || '').trim().length > 0 && categoryValidForPublish;
    const okContent = (content || '').trim().length >= 50;
    return okTitle && okCategory && okContent;
  }, [title, category, content, categoryValidForPublish]);

  // Role gate stays in place; required fields gate controls enable/disable.
  const roleCanPublish = editorialAccess.canPublish;
  const editingPublished = computedMode === 'edit' && status === 'published';
  const canPublish = roleCanPublish && requiredForPublishOk && publishEnabled && !needsLatestRefresh && !editingPublished
    && currentArticleRecord?.status !== 'deleted';
  const canChangeSpotlightPriority = effectiveUserRole === 'founder' || effectiveUserRole === 'editor' || effectiveUserRole === 'admin';
  const canManagePulseContributors = effectiveUserRole === 'founder'
    || effectiveUserRole === 'admin'
    || effectiveSpecialRights.includes(computedMode === 'edit' ? 'can_edit_news' : 'can_create_news');

  const publishMissing: string[] = useMemo(() => {
    const missing: string[] = [];
    if ((title || '').trim().length === 0) missing.push('Title');
    if (!String(category || '').trim()) missing.push('Category');
    if (category && !categoryValidForPublish) missing.push('Valid Category');
    if ((content || '').trim().length < 50) missing.push('Content (min 50 chars)');
    if (isSponsoredArticle && !String(sponsorBrandName || '').trim()) missing.push('Sponsor / Brand Name');
    if (isSponsoredArticle && !String(sponsorDisclosure || '').trim()) missing.push('Sponsor Disclosure');
    if ((String(sponsorCtaText || '').trim() && !String(sponsorCtaUrl || '').trim()) || (!String(sponsorCtaText || '').trim() && String(sponsorCtaUrl || '').trim())) {
      missing.push('CTA Text + CTA URL');
    }
    return missing;
  }, [title, content, category, categoryValidForPublish, isSponsoredArticle, sponsorBrandName, sponsorDisclosure, sponsorCtaText, sponsorCtaUrl]);

  const previewEnabled = (title || '').trim().length > 0 && (content || '').trim().length > 0;
  const publishTooltip = !publishEnabled
    ? 'Publishing temporarily disabled'
    : (!roleCanPublish ? 'Not authorized to publish' : (publishMissing.length ? `Fill ${publishMissing.join(', ')}` : undefined));

  const currentHash = useMemo(() => {
    return snapshotHash(buildSnapshot());
  }, [title, slug, summary, content, category, editorialType, youthPulseTrack, faithTopic, lastSavedSnapshot.category, lastSavedSnapshot.faithTopic, pulseDialogue, authorByline, language, translationGroupId, status, tags, coverImageUrl, coverImagePublicId, isBreaking, spotlightEnabled, spotlightPinned, spotlightPriority, spotlightExpiryTime, publishedAt, state, district, city, isSponsoredArticle, sponsorBrandName, sponsorDisclosure, sponsorCtaText, sponsorCtaUrl]);

  const isDirty = useMemo(() => {
    return currentHash !== lastSavedHash || hasPendingLanguageChanges || trendingTopics.isDirty;
  }, [currentHash, lastSavedHash, hasPendingLanguageChanges, trendingTopics.isDirty]);

  dirtyRef.current = isDirty;
  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty]);

  useUnsavedChanges(isDirty, mutation.isPending || isPublishing || automaticTranslationMutation.isPending);

  const saveStatusText = useMemo(() => {
    if (isPublishing) return 'Publishing…';
    if (isSaving || mutation.isPending) return 'Saving…';
    if (autosaveFailed) return 'Autosave failed — retry';
    if (!lastSavedAt) return isDirty ? 'Unsaved changes' : 'Not saved yet';
    const time = new Date(lastSavedAt);
    const timeLabel = time.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if (isDirty) return 'Unsaved changes';
    return `All changes saved · ${timeLabel}`;
  }, [autosaveFailed, isDirty, isPublishing, isSaving, lastSavedAt, mutation.isPending]);

  const languageOk = founderOverride || ['en', 'hi', 'gu'].every((l) => ((langIssues as any)[l] || []).length === 0);
  const seoBadgeText = '—';
  const readabilityBadgeText = typeof readabilityGrade === 'number' ? String(readabilityGrade) : '—';

  const accordionItems: AccordionItem[] = useMemo(() => {
    const hasLangIssues = !languageOk;

    const badgeClsOk = 'text-[11px] px-2 py-0.5 rounded-full border border-slate-200 bg-slate-50 text-slate-700';
    const badgeClsWarn = 'text-[11px] px-2 py-0.5 rounded-full border border-amber-200 bg-amber-50 text-amber-800';

    return [
      {
        id: 'lang',
        title: 'Language Guard',
        badge: <span className={languageOk ? badgeClsOk : badgeClsWarn}>{languageOk ? '✅' : '⚠️'}</span>,
        defaultOpen: false,
        forceOpenWhen: hasLangIssues,
        children: (
          <div className="space-y-3">
            <div className="flex gap-2 flex-wrap">
              {(['en','hi','gu'] as const).map(l => (
                <button type="button" key={l} onClick={()=>runLanguageCheck(l)} className="btn-secondary text-xs">Check {l.toUpperCase()}</button>
              ))}
            </div>
            <div className="space-y-2">
              {(['en','hi','gu'] as const).map(l => (
                <div key={l} className="text-xs">
                  <strong>{l.toUpperCase()}:</strong> {(langIssues[l]||[]).length === 0 ? 'No issues ✅' : `${(langIssues[l]||[]).length} issues`}
                  {(langIssues[l]||[]).map((iss,i)=>(<div key={i} className="text-red-600">• {iss.message}</div>))}
                </div>
              ))}
            </div>
          </div>
        ),
      },
      {
        id: 'seo',
        title: 'SEO Preview',
        badge: <span className={badgeClsOk}>{seoBadgeText}</span>,
        defaultOpen: false,
        forceOpenWhen: false,
        children: (
          <div className="space-y-1">
            <div className="text-xs">Title Tag Preview: {title || 'Untitled'} | News Pulse</div>
            <div className="text-xs">Meta Description: {(summary||'').slice(0,140)}</div>
          </div>
        ),
      },
      {
        id: 'readability',
        title: 'Readability',
        badge: <span className={badgeClsOk}>{readabilityBadgeText}</span>,
        defaultOpen: false,
        forceOpenWhen: false,
        children: (
          <div className="space-y-2">
            <button type="button" onClick={runReadability} className="btn-secondary text-xs">Analyze</button>
            <div className="text-xs">Grade: {readabilityGrade ?? '—'}</div>
            <div className="text-xs">Reading Time: {readingSeconds ? `${readingSeconds}s` : '—'}</div>
          </div>
        ),
      },
    ];
  }, [content, language, langIssues, languageOk, readabilityBadgeText, readabilityGrade, readingSeconds, runLanguageCheck, runReadability, seoBadgeText, summary, title]);

  async function beginPublishFlow() {
    if (publishFlowInFlightRef.current || mutationInFlightRef.current || generationInFlightRef.current || isSaving || isPublishing) return;
    if (!canPublish) return;
    // Guard: required fields
    if (publishMissing.length > 0) return;
    publishFlowInFlightRef.current = true;

    // Client-side slug fix-up before publish
    const fixed = ensureValidSlug(slug, title);
    if (fixed && fixed !== slug) {
      if (effectiveId) {
        toast.error('Review the saved slug before publishing. The existing URL was not changed.');
        publishFlowInFlightRef.current = false;
        return;
      }
      setSlug(fixed);
      setAutoSlug(false);
    }

    // Slug uniqueness gate (final check before publish)
    if (fixed) {
      if (!await runSlugAvailabilityCheck(fixed)) {
        toast.error('Slug unavailable or ownership not confirmed. Publication was not attempted.');
        publishFlowInFlightRef.current = false;
        return;
      }
    }

    const needsLangConfirm = !founderOverride && !languageOk;

    const proceed = () => {
      publishFlowInFlightRef.current = false;
      handlePublish();
    };

    if (needsLangConfirm) {
      setConfirmState({
        title: 'Language issues detected — publish anyway?',
        description: 'Language Guard found issues. You can publish anyway, but review is recommended.',
        confirmLabel: 'Publish Anyway',
        cancelLabel: 'Cancel',
        onConfirm: () => { setConfirmState(null); proceed(); },
      });
      return;
    }

    proceed();
  }

  const previewDraft = getDraftForLanguage(previewLanguage);
  const sourceLanguageForReview = translationSourceLanguage || language;
  const translationStatusVisible = !!effectiveId || !!translationGroupIdTrimmed;
  const automaticProgressLabel = (() => {
    if (translationJobStatus === 'failed') return 'Failed';
    if (translationJobStatus === 'outdated') return 'Outdated';
    const targets = translationTargets.filter((code) => code !== language);
    if (!targets.length) return 'Waiting';
    const readyCount = targets.filter((code) => !!translationVariants[code]).length;
    if (readyCount === targets.length && readyCount > 0) return 'Ready for review';
    if (automaticTranslationMutation.isPending || translationJobStatus === 'translating') return 'Translating';
    if (readyCount > 0) return 'Partially completed';
    return 'Waiting';
  })();
  const getAutomaticTranslationStatusLabel = (code: LangCode): string => {
    if (code === sourceLanguageForReview && translationVariants[code]) return 'Source';
    const variant = translationVariants[code];
    if (variant) {
      const storedState = translationGroupQuery.data?.translationStates?.[code];
      if (storedState === 'pending' || storedState === 'failed') return `Present - translation ${storedState}`;
      if (!variant.title?.trim() || !variant.content?.trim()) return 'Present - incomplete translation';
      return 'Ready for review';
    }
    if (translationJobStatus === 'failed' && translationTargets.includes(code)) return 'Translation failed';
    if (translationJobStatus === 'outdated' && translationTargets.includes(code)) return 'Outdated';
    const syncEntry = translationSyncStatuses[code];
    if (syncEntry?.state === 'regenerating') return automaticTranslationMutation.isPending ? 'Translating' : 'Queued';
    return translationStatusVisible ? verifiedMissingLanguages.includes(code) ? 'Missing (verified)' : 'Unverified' : '';
  };
  return (
    <form onSubmit={e=> { e.preventDefault(); if (editingPublished) saveDraft(); else void beginPublishFlow(); }} className="space-y-6 pb-28">
      <div className="grid grid-cols-1 md:grid-cols-12 gap-6 md:h-[calc(100vh-10rem)] md:overflow-hidden md:items-start">
        {/* LEFT: Main editor */}
        <div className="md:col-span-8 space-y-4 md:h-full md:overflow-auto md:pr-2">
          <div className="card p-4 space-y-4">
            <div>
              <label className="block text-sm font-medium">Title</label>
              <input value={title} onChange={e=> setTitle(e.target.value)} className="w-full border px-2 py-2 rounded" required />
            </div>
            <div>
              <div className="flex items-center justify-between">
                <label className="block text-sm font-medium">Slug</label>
                <label className="text-xs flex items-center gap-1 select-none">
                  <input type="checkbox" checked={autoSlug} onChange={e=> setAutoSlug(e.target.checked)} /> Auto
                </label>
              </div>
              <input
                value={slug}
                onChange={e=> {
                  setSlug(e.target.value);
                  if (slugCheck.checkedSlug && slugCheck.checkedSlug !== e.target.value) {
                    setSlugCheck(s => ({ ...s, status: s.status === 'checking' ? 'checking' : 'idle' }));
                  }
                }}
                onBlur={() => {
                  const fixed = ensureValidSlug(slug, title);
                  if (fixed && fixed !== slug) {
                    if (effectiveId) {
                      setSlugCheck({ status: 'error', checkedSlug: slug, message: 'Review the saved slug. The existing URL was not changed.' });
                      return;
                    }
                    setSlug(fixed);
                    setAutoSlug(false);
                    void runSlugAvailabilityCheck(fixed);
                    return;
                  }
                  void runSlugAvailabilityCheck((slug || '').trim());
                }}
                className="w-full border px-2 py-2 rounded"
              />

              <div className="mt-2 text-xs">
                <div className="text-slate-600">Preview: /story/{ensureValidSlug(slug, title) || '<slug>'}</div>
                {slugCheck.status === 'checking' && <span className="text-slate-600">Checking…</span>}
                {slugCheck.status === 'available' && <span className="text-green-700">✅ Slug available</span>}
                {slugCheck.status === 'taken' && <span className="text-red-600">{slugCheck.message || 'Slug already exists'}</span>}
                {slugCheck.status === 'error' && <span className="text-amber-700">{slugCheck.message || 'Could not verify slug availability'}</span>}
              </div>

              {slugCheck.status === 'taken' && (slugCheck.suggestions?.length ?? 0) > 0 && (
                <div className="mt-2 flex items-center gap-2 flex-wrap">
                  <span className="text-xs text-slate-600">Try:</span>
                  {slugCheck.suggestions!.map(sug => (
                    <button
                      type="button"
                      key={sug}
                      className="text-xs px-2 py-1 rounded border bg-white hover:bg-slate-50"
                      onClick={() => {
                        setSlug(sug);
                        setAutoSlug(false);
                        void runSlugAvailabilityCheck(sug);
                      }}
                    >
                      {sug}
                    </button>
                  ))}
                </div>
              )}

            </div>
            <div>
              <div className="flex items-center justify-between">
                <label className="block text-sm font-medium">Summary</label>
                <label className="text-xs flex items-center gap-1 select-none">
                  <input type="checkbox" checked={autoSummary} onChange={e=> toggleSummaryAuto(e.target.checked)} /> Auto
                </label>
              </div>
              <textarea value={summary} onChange={e=> editSummary(e.target.value)} rows={3} className="w-full border px-2 py-2 rounded" />
              {breakingChecked && !summary.trim() && (
                <div className="mt-1 text-[11px] text-amber-700">Summary is recommended for breaking stories (ticker previews look better).</div>
              )}
              <div className="mt-2 flex gap-2 flex-wrap">
                {summary.length > 200 && <button type="button" onClick={() => editSummary(summary.slice(0,160).replace(/\s+\S*$/, '') + '…')} className="btn-secondary text-[11px] px-2 py-1">Trim to ~160</button>}
              </div>
            </div>
            <div>
              <div className="flex items-center justify-between gap-3">
                <label className="block text-sm font-medium">Content</label>
                <div className="text-xs text-slate-600">Words: {wordCount}</div>
              </div>
              {isSponsoredArticle ? (
                <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950">
                  Sponsored Article is on. This story will keep sponsor details separate from normal editorial content.
                </div>
              ) : null}
              <RichTextEditor
                value={content}
                onChange={setContent}
                placeholder="Write article content…"
                onPendingUploadChange={setInlineImageUploadPending}
              />
            </div>
          </div>
        </div>

        {/* RIGHT: Sidebar */}
        <aside className="md:col-span-4 space-y-3 md:h-full md:overflow-auto md:pr-2">
          <div className="card p-4">
            <div className="text-sm font-semibold mb-3">Publishing Settings</div>
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium">Category</label>
                <select value={category} onChange={e=> {
                  const nextCategory = e.target.value;
                  setCategory(nextCategory);
                  setFaithTopic(nextCategory === 'faith-culture' && lastSavedSnapshot.category === 'faith-culture' && isFaithCultureTopic(lastSavedSnapshot.faithTopic)
                    ? lastSavedSnapshot.faithTopic
                    : undefined);
                }} className="w-full border px-2 py-2 rounded">
                  <option value="" disabled>Select category…</option>
                  {ARTICLE_CATEGORY_OPTIONS.filter((opt) =>
                    (opt.key !== 'breaking' && opt.key !== 'inspiration-hub') ||
                    (computedMode === 'edit' && opt.key === category)
                  ).map((opt) => (
                    <option key={opt.key} value={opt.key}>{opt.label}</option>
                  ))}
                </select>
                {roleCanPublish && publishEnabled && !String(category || '').trim() && ((title || '').trim() || (content || '').trim()) && (
                  <div className="mt-1 text-xs text-red-600">Category is required to publish.</div>
                )}
                {category && !categoryValidForPublish && (
                  <div className="mt-1 text-xs text-red-600">Category is not allowed. Please choose a supported category.</div>
                )}
              </div>

              {category === 'editorial' && (
                <div>
                  <label className="block text-xs font-medium">Editorial Type</label>
                  <select value={editorialType} onChange={e=> setEditorialType(normalizeEditorialType(e.target.value))} className="w-full border px-2 py-2 rounded">
                    <option value="editorial">Editorial</option>
                    <option value="special_story">Special Story</option>
                  </select>
                </div>
              )}

              {category === 'youth-pulse' && (
                <div>
                  <label className="block text-xs font-medium">Youth Pulse Track</label>
                  <select value={youthPulseTrack} onChange={e=> setYouthPulseTrack((e.target.value || '') as YouthPulseTrack | '')} className="w-full border px-2 py-2 rounded">
                    <option value="">Select Youth Pulse track…</option>
                    {YOUTH_PULSE_TRACK_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </div>
              )}

              {category === 'faith-culture' && (
                <div>
                  <label htmlFor="faith-culture-topic" className="block text-xs font-medium">Faith &amp; Culture Topic</label>
                  <select
                    id="faith-culture-topic"
                    value={faithTopic ?? ''}
                    disabled={faithTopicReadOnly}
                    aria-describedby={faithTopicReadOnly ? 'faith-culture-topic-source-note' : undefined}
                    onChange={(e) => {
                      const value = e.target.value;
                      if (value && !isFaithCultureTopic(value)) {
                        toast.error('Select a supported Faith & Culture topic.');
                        return;
                      }
                      setFaithTopic(value || null);
                    }}
                    className="w-full border px-2 py-2 rounded"
                  >
                    <option value="">Select topic</option>
                    {faithTopic && !isFaithCultureTopic(faithTopic) ? (
                      <option value={faithTopic} disabled>Unrecognized saved topic (unchanged)</option>
                    ) : null}
                    {FAITH_CULTURE_TOPIC_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                  {faithTopic && !isFaithCultureTopic(faithTopic) ? (
                    <div className="mt-1 text-[11px] text-slate-600">
                      Saved topic: {faithTopic}. Kept unchanged unless you select a topic or choose Select topic to clear it.
                    </div>
                  ) : null}
                  {faithTopicReadOnly ? (
                    <div id="faith-culture-topic-source-note" className="mt-1 text-[11px] text-slate-600">
                      Faith &amp; Culture Topic is managed from the source article.
                    </div>
                  ) : null}
                </div>
              )}

              {category === PULSE_DIALOGUE_CATEGORY && (
                <PulseDialogueDetailsSection
                  value={pulseDialogue}
                  onChange={setPulseDialogue}
                  selectedContributor={selectedPulseContributor}
                  onSelectedContributorChange={setSelectedPulseContributor}
                  canManageContributors={canManagePulseContributors}
                />
              )}

              {category !== PULSE_DIALOGUE_CATEGORY && (
                <AuthorBylineSection
                  key={effectiveId || 'new'}
                  value={authorByline}
                  onChange={setAuthorByline}
                  uploadEnabled={coverUploadEnabled}
                  uploadStatusText={coverUploadStatusText}
                  onUploadPendingChange={setAuthorPhotoUploadPending}
                />
              )}

              <div className="pt-2 border-t border-slate-200">
                <div className="flex items-center justify-between gap-3 mb-2">
                  <div className="text-xs font-medium">Location Tags (Gujarat)</div>
                  <button
                    type="button"
                    className="text-[11px] text-slate-600 hover:text-slate-900 underline"
                    onClick={() => setLocationTagsCollapsed((v) => !v)}
                  >
                    {locationTagsCollapsed ? 'Show' : 'Minimize'}
                  </button>
                </div>
                {!locationTagsCollapsed && (
                  <>
                    {[
                      { label: 'District', placeholder: 'Select district...', prefix: 'district', options: GUJARAT_DISTRICTS, selected: selectedDistrictSlugs },
                      { label: 'Big City', placeholder: 'Select city...', prefix: 'city', options: GUJARAT_CITIES, selected: selectedCitySlugs },
                    ].map(({ label, placeholder, prefix, options, selected }) => {
                      const selectionLabel = [...selected].map((slug) => options.find((option) => option.slug === slug)?.label || slug).join(', ');
                      return (
                        <div key={prefix} className="mt-3">
                          <div className="mb-1 text-xs font-medium">{label}</div>
                          <details>
                            <summary aria-label={label} title={selectionLabel || placeholder} className="list-inside cursor-pointer truncate rounded border bg-white px-2 py-2 text-sm">
                              {selectionLabel || placeholder}
                            </summary>
                            <div role="group" aria-label={`${label} options`} className="mt-1 max-h-44 overflow-y-auto rounded border border-slate-200 bg-white p-2">
                              {options.map((option) => (
                                <label key={option.slug} className="flex cursor-pointer items-center gap-2 px-1 py-1 text-sm">
                                  <input type="checkbox" value={option.slug} checked={selected.has(option.slug)} onChange={() => toggleGujaratLocationTag(`${prefix}:${option.slug}`)} />
                                  {option.label}
                                </label>
                              ))}
                            </div>
                          </details>
                        </div>
                      );
                    })}

                    <details className="mt-3">
                      <summary className="text-[11px] text-slate-600 cursor-pointer select-none">Other location fields (optional)</summary>
                      <div className="mt-2 space-y-2">
                        <input value={state} onChange={e=> setState(e.target.value)} className="w-full border px-2 py-2 rounded text-sm" placeholder="State" />
                        <input value={district} onChange={e=> setDistrict(e.target.value)} className="w-full border px-2 py-2 rounded text-sm" placeholder="District" />
                        <input value={city} onChange={e=> setCity(e.target.value)} className="w-full border px-2 py-2 rounded text-sm" placeholder="City" />
                      </div>
                    </details>
                  </>
                )}
              </div>
              <div>
                <label className="block text-xs font-medium">Language</label>
                <select value={language} onChange={e=> selectLanguageWorkspace(normalizeLang(e.target.value))} className="w-full border px-2 py-2 rounded" required>
                  <option value="en" disabled={!!effectiveId && !translationVariants.en}>English (en)</option>
                  <option value="hi" disabled={!!effectiveId && !translationVariants.hi}>Hindi (hi)</option>
                  <option value="gu" disabled={!!effectiveId && !translationVariants.gu}>Gujarati (gu)</option>
                </select>
                {!languagesQuery.isLoading && !languageValidForPublish && language && (
                  <div className="mt-1 text-xs text-red-600">Selected language is not supported.</div>
                )}
                {mixedScriptWarnings.length > 0 && (
                  <div className="mt-1 space-y-1">
                    {mixedScriptWarnings.map((m) => (
                      <div key={m} className="text-[11px] text-amber-700">{m}</div>
                    ))}
                  </div>
                )}
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-xs font-semibold text-slate-900">Automatic Translation</div>
                  {translationStatusVisible ? (
                    <span className="rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[11px] text-slate-700">{automaticProgressLabel}</span>
                  ) : null}
                </div>

                <div className="mt-3 space-y-3">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-700">Source Language</label>
                    <div className="rounded border border-slate-200 bg-white px-2 py-2 text-sm text-slate-800">
                      {isLangCode(generationSourceLanguage)
                        ? `${ARTICLE_LANGUAGE_LABELS[generationSourceLanguage]} (${generationSourceLanguage})`
                        : effectiveId ? 'Canonical source unverified' : `${ARTICLE_LANGUAGE_LABELS[language]} (${language})`}
                    </div>
                    <div className="mt-1 text-[11px] text-slate-500">Generation uses the verified, saved source, not the currently selected language buffer.</div>
                  </div>

                  <div>
                    <div className="text-[11px] font-medium text-slate-700">Translate into</div>
                    <div className="mt-1 grid grid-cols-1 gap-1">
                      {ARTICLE_LANGUAGE_CODES.map((code) => {
                        const isSource = code === (generationSourceLanguage || language);
                        const checked = !isSource && translationTargets.includes(code);
                        return (
                          <label key={`translate-target-${code}`} className={`flex items-center gap-2 text-xs ${isSource ? 'text-slate-400' : 'text-slate-700'}`}>
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={isSource}
                              onChange={(e) => {
                                setTranslationTargets((prev) => {
                                  const next = new Set(prev.filter((item) => item !== (generationSourceLanguage || language)));
                                  if (e.target.checked) next.add(code);
                                  else next.delete(code);
                                  return ARTICLE_LANGUAGE_CODES.filter((item) => next.has(item));
                                });
                              }}
                            />
                            {ARTICLE_LANGUAGE_LABELS[code]}{isSource ? ' (source)' : ''}
                          </label>
                        );
                      })}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      className="btn-secondary text-xs"
                      disabled={!canGenerateTranslations || automaticTranslationMutation.isPending || mutation.isPending}
                      onClick={() => triggerAutomaticTranslationJob('generate')}
                    >Generate Translations</button>
                    <button
                      type="button"
                      className="btn-secondary text-xs"
                      disabled={!canGenerateTranslations || automaticTranslationMutation.isPending || mutation.isPending}
                      onClick={() => triggerAutomaticTranslationJob('regenerate')}
                    >Regenerate Translations</button>
                  </div>

                  <label className="flex items-center gap-2 text-xs text-slate-700">
                    <input
                      type="checkbox"
                      checked={generateTranslationsAfterSave}
                      disabled={!canGenerateTranslations || automaticTranslationMutation.isPending}
                      onChange={(e) => setGenerateTranslationsAfterSave(e.target.checked)}
                    />
                    Generate translations after Save Draft
                  </label>
                  <div className="text-[11px] text-slate-600">
                    {isNewStoryTranslationWorkflow
                      ? 'A new story saves its source first, then queues the selected other languages once. Generated drafts require translation review.'
                      : 'Only verified missing editions are generated from the saved source, without overwriting existing editions or local edits. Generated drafts require translation review.'}
                  </div>
                  {automaticGenerationLimitation && <div className="text-[11px] text-amber-700">{automaticGenerationLimitation}</div>}
                  {generationMessage && <div role="alert" className="text-xs text-amber-800">{generationMessage}</div>}

                  {translationStatusVisible ? (
                    <div className="rounded border border-slate-200 bg-white p-2">
                      <div className="text-[11px] font-semibold text-slate-700">Translation Status</div>
                      <div className="mt-2 space-y-1 text-[11px]">
                        {ARTICLE_LANGUAGE_CODES.map((code) => {
                          const variant = translationVariants[code];
                          const variantId = variant ? articleCmsId(variant) : null;
                          const statusLabel = getAutomaticTranslationStatusLabel(code);
                          return (
                            <div key={`auto-status-${code}`} className="flex items-center justify-between gap-2">
                              <span className="text-slate-700">{ARTICLE_LANGUAGE_LABELS[code]}</span>
                              <div className="flex items-center gap-2">
                                <span className={statusLabel === 'Translation failed' ? 'text-red-700' : statusLabel === 'Missing' || statusLabel === 'Outdated' ? 'text-amber-700' : 'text-slate-700'}>
                                  {statusLabel}
                                </span>
                                {variantId && code !== sourceLanguageForReview ? (
                                  <button
                                    type="button"
                                    className="underline text-slate-700 hover:text-slate-900"
                                    onClick={() => navigate(`/admin/articles/${encodeURIComponent(variantId)}/edit`)}
                                  >Review {ARTICLE_LANGUAGE_LABELS[code]}</button>
                                ) : null}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ) : null}
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium">Translation Group ID (optional)</label>
                <input
                  value={translationGroupId}
                  onChange={(e) => setTranslationGroupId(e.target.value)}
                  readOnly={!!effectiveId}
                  className="w-full border px-2 py-2 rounded text-sm"
                  placeholder="Leave empty to auto-generate on save"
                />
                {translationGroupId ? (
                  <div className="mt-1 text-[11px] text-slate-500">Group: {translationGroupId}</div>
                ) : (
                  <div className="mt-1 text-[11px] text-slate-500">
                    {effectiveId
                      ? 'No stored group key. Updating this edition will not create one.'
                      : 'Save once to generate a group id.'}
                  </div>
                )}

                {translationStatusVisible ? (
                  <div className="mt-3 rounded border border-slate-200 bg-white p-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-xs font-semibold">Translations</div>
                      <div className="text-[11px] text-slate-600">
                        {groupStatus ? `Group Status: ${groupStatus}` : 'Group Status: —'}
                      </div>
                    </div>

                    <div className="mt-3 rounded border border-slate-200 bg-slate-50 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="text-[11px] uppercase tracking-wide text-slate-500">Article Mode</div>
                          <div className="text-sm font-semibold text-slate-900">
                            {isMasterArticle ? 'Master Article' : 'Linked Version'}
                          </div>
                        </div>
                        <div className="text-right">
                          <div className="text-[11px] uppercase tracking-wide text-slate-500">Linked Versions</div>
                          <div className="mt-1 flex flex-wrap justify-end gap-1">
                            {(['en', 'hi', 'gu'] as const).map((code) => {
                              const present = linkedVersionCodes.includes(code);
                              return (
                                <span
                                  key={`linked-${code}`}
                                  className={
                                    'inline-flex rounded-full border px-2 py-0.5 text-[11px] ' +
                                    (present ? 'border-slate-300 bg-white text-slate-800' : 'border-slate-200 bg-slate-100 text-slate-400')
                                  }
                                >
                                  {code.toUpperCase()}
                                </span>
                              );
                            })}
                          </div>
                        </div>
                      </div>

                      {isMasterArticle ? (
                        <div className="mt-3 rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] text-emerald-900">
                          Linked language versions stay separate. Publishing or changing media here does not update other stories.
                        </div>
                      ) : null}
                    </div>

                    {translationGroupQuery.isFetching ? (
                      <div className="mt-2 text-[11px] text-slate-500">Loading variants…</div>
                    ) : null}
                    {editionIdentityError ? (
                      <div className="mt-2 text-[11px] text-amber-700">
                        {typeof editionIdentityError === 'string' ? editionIdentityError
                          : normalizeArticleError(editionIdentityError, editionIdentityError instanceof ArticleEditionIdentityError
                            ? editionIdentityError.message : 'Could not verify language editions').message}
                      </div>
                    ) : null}
                    <div className="mt-2 text-[11px] text-amber-700">
                      Unverified editions cannot be opened, saved or created. Verified missing editions can only be generated explicitly as review drafts.
                    </div>
                    {editorialAccess.canManageNews ? (
                      <button type="button" className="mt-1 text-[11px] underline"
                        disabled={translationGroupQuery.isFetching || mutation.isPending || automaticTranslationMutation.isPending}
                        onClick={() => { void translationGroupQuery.refetch(); }}>
                        Verify language editions
                      </button>
                    ) : null}

                    <div className="mt-3 rounded border border-slate-200 bg-slate-50 p-3">
                      <div className="text-xs font-semibold text-slate-900">Translation Sync Status</div>
                      <div className="mt-2 space-y-2">
                        {(['en', 'hi', 'gu'] as const).map((code) => {
                          const syncEntry = translationSyncStatuses[code];
                          const tone = getTranslationSyncTone(syncEntry.state);
                          const badgeCls = tone === 'ok'
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                            : tone === 'warn'
                              ? 'border-amber-200 bg-amber-50 text-amber-800'
                              : 'border-slate-200 bg-white text-slate-700';

                          return (
                            <div key={`sync-${code}`} className="flex items-center justify-between gap-2 text-[11px]">
                              <span className="font-medium text-slate-700">{languageLabel(code)}</span>
                              <div className="flex items-center gap-2">
                                {syncEntry.detail ? <span className="text-slate-500">{syncEntry.detail}</span> : null}
                                <span className={`inline-flex rounded-full border px-2 py-0.5 ${badgeCls}`}>
                                  {getTranslationSyncLabel(syncEntry.state)}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    <div className="mt-2 space-y-2">
                      {(['en', 'hi', 'gu'] as const).map((code) => {
                        const v = translationVariants[code];
                        const badges = !v && verifiedMissingLanguages.includes(code)
                          ? [{ text: 'Missing (verified)', tone: 'warn' as const }] : getTranslationBadges(v);
                        const isActive = language === code;
                        const idForVariant = v ? articleCmsId(v) : null;
                        const isPresent = !!v;

                        return (
                          <div key={code} className="flex items-center justify-between gap-2">
                            <button
                              type="button"
                              className={
                                'px-2 py-1 rounded border text-xs ' +
                                (isActive ? 'bg-black text-white border-black' : 'bg-white hover:bg-slate-50')
                              }
                              onClick={() => { if (!isActive) createLinkedTranslation(code); }}
                              disabled={!idForVariant || mutation.isPending}
                              title={idForVariant ? 'Open this language variant' : 'Edition identity unverified'}
                            >
                              {code.toUpperCase()}
                            </button>

                            <div className="flex flex-wrap items-center justify-center gap-1">
                              {badges.map((badge) => {
                                const badgeCls = badge.tone === 'ok'
                                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                                  : badge.tone === 'warn'
                                    ? 'border-amber-200 bg-amber-50 text-amber-800'
                                    : 'border-slate-200 bg-slate-50 text-slate-700';

                                return (
                                  <span key={`${code}-${badge.text}`} className={`inline-flex px-2 py-0.5 rounded-full border text-[11px] ${badgeCls}`}>
                                    {badge.text}
                                  </span>
                                );
                              })}
                            </div>

                            <div className="flex items-center gap-2">
                              {idForVariant ? (
                                <button
                                  type="button"
                                  className="text-[11px] underline text-slate-700 hover:text-slate-900"
                                  onClick={() => createLinkedTranslation(code)}
                                  disabled={isActive}
                                >
                                  {isActive ? 'Editing' : 'Edit'}
                                </button>
                              ) : !isPresent ? (
                                <button
                                  type="button"
                                  className="text-[11px] underline text-slate-700 hover:text-slate-900"
                                  onClick={() => createLinkedTranslation(code)}
                                  disabled={!!missingGenerationLimitation || !verifiedMissingLanguages.includes(code)
                                    || !!editionIdsRef.current[code] || requestedEditionsRef.current.has(code)
                                    || mutation.isPending || automaticTranslationMutation.isPending}
                                  title={missingGenerationLimitation || 'Generate a missing draft for translation review'}
                                >
                                  Create
                                </button>
                              ) : (
                                <span className="text-[11px] text-slate-500">Covered</span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    <div className="mt-2 text-[11px] text-slate-600">
                      Publishing updates the whole story. Backend validates and synchronizes eligible EN/HI/GU versions.
                    </div>
                  </div>
                ) : null}

                {effectiveId && String(translationGroupId || '').trim() ? (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {language !== 'hi' ? (
                      <button
                        type="button"
                        className="px-2 py-1 rounded border text-xs bg-white hover:bg-slate-50"
                        onClick={() => createLinkedTranslation('hi')}
                        disabled={(!translationVariants.hi && (!!missingGenerationLimitation || !verifiedMissingLanguages.includes('hi')
                          || !!editionIdsRef.current.hi || requestedEditionsRef.current.has('hi')))
                          || mutation.isPending || automaticTranslationMutation.isPending}
                        title={!translationVariants.hi ? missingGenerationLimitation || 'Generate a missing draft for translation review' : undefined}
                      >Create Hindi version</button>
                    ) : null}
                    {language !== 'gu' ? (
                      <button
                        type="button"
                        className="px-2 py-1 rounded border text-xs bg-white hover:bg-slate-50"
                        onClick={() => createLinkedTranslation('gu')}
                        disabled={(!translationVariants.gu && (!!missingGenerationLimitation || !verifiedMissingLanguages.includes('gu')
                          || !!editionIdsRef.current.gu || requestedEditionsRef.current.has('gu')))
                          || mutation.isPending || automaticTranslationMutation.isPending}
                        title={!translationVariants.gu ? missingGenerationLimitation || 'Generate a missing draft for translation review' : undefined}
                      >Create Gujarati version</button>
                    ) : null}
                  </div>
                ) : null}
              </div>
              <div>
                <label className="block text-xs font-medium">Status</label>
                <select
                  value={status}
                  onChange={e=> {
                    setStatus(e.target.value as any);
                    setStatusExplicitlyChanged(true);
                  }}
                  disabled={!editorialAccess.canSchedule || editingPublished || mutation.isPending}
                  className="w-full border px-2 py-2 rounded"
                >
                  <option value='draft'>Draft</option>
                  {(editorialAccess.canSchedule || status === 'scheduled') && <option value='scheduled'>Scheduled</option>}
                  {editingPublished && <option value='published'>Published</option>}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium">Spotlight Priority</label>
                <select
                  value={spotlightPriority}
                  onChange={(e) => setSpotlightPriority(normalizeSpotlightPriority(e.target.value))}
                  disabled={!canChangeSpotlightPriority}
                  className="w-full border px-2 py-2 rounded"
                  title={!canChangeSpotlightPriority ? 'Not authorized to change Spotlight Priority' : undefined}
                >
                  {SPOTLIGHT_PRIORITY_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="text-xs font-semibold text-slate-900">Sponsored Article</div>
                    <div className="mt-1 text-[11px] text-slate-600">Use this only for paid article pages so normal editorial stories stay separate and clean.</div>
                  </div>
                  <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
                    <input
                      type="checkbox"
                      checked={isSponsoredArticle}
                      onChange={(e) => setIsSponsoredArticle(e.target.checked)}
                    />
                    Mark as Sponsored Article
                  </label>
                </div>

                {isSponsoredArticle ? (
                  <div className="mt-3 space-y-3">
                    <div>
                      <label className="block text-xs font-medium">Sponsor / Brand Name</label>
                      <input
                        value={sponsorBrandName}
                        onChange={(e) => setSponsorBrandName(e.target.value)}
                        className="w-full border px-2 py-2 rounded text-sm"
                        placeholder="Enter sponsor or brand name"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium">Sponsor Disclosure</label>
                      <input
                        value={sponsorDisclosure}
                        onChange={(e) => setSponsorDisclosure(e.target.value)}
                        className="w-full border px-2 py-2 rounded text-sm"
                        placeholder="Example: Sponsored by Brand Name"
                      />
                    </div>
                    <div className="grid grid-cols-1 gap-3">
                      <div>
                        <label className="block text-xs font-medium">CTA Text</label>
                        <input
                          value={sponsorCtaText}
                          onChange={(e) => setSponsorCtaText(e.target.value)}
                          className="w-full border px-2 py-2 rounded text-sm"
                          placeholder="Example: Learn More"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium">CTA URL</label>
                        <input
                          value={sponsorCtaUrl}
                          onChange={(e) => setSponsorCtaUrl(e.target.value)}
                          className="w-full border px-2 py-2 rounded text-sm"
                          placeholder="https://..."
                        />
                      </div>
                    </div>
                    <div className="text-[11px] text-slate-600">
                      These fields control the Sponsored Article page CTA directly. If you leave them blank, the public page only falls back to a linked Sponsored Feature CTA when a real combo link exists.
                    </div>
                    <div className="text-[11px] text-slate-600">
                      When Mark as Sponsored Article is on, this article saves and publishes as a Sponsored Article without changing the normal Add Article flow.
                    </div>
                  </div>
                ) : null}
              </div>
              {status === 'scheduled' && (
                <div>
                  <label className="block text-xs font-medium">Schedule (UTC)</label>
                  <input type="datetime-local" value={scheduledAt} disabled={!editorialAccess.canSchedule} onChange={e=> setScheduledAt(e.target.value)} className="w-full border px-2 py-2 rounded" />
                </div>
              )}
              <TrendingTopicSelector topics={trendingTopics}
                disabled={isSaving || isPublishing || mutation.isPending || needsLatestRefresh || refreshingArticle || currentArticleRecord?.status === 'deleted'} />
              <div>
                <label className="block text-xs font-medium mb-1">Tags</label>
                <TagInput value={tags.filter((tag) => !trendingTopics.isProtectedTag(tag))} onChange={setTagsSafe} />
                <p className="mt-1 text-xs text-slate-500">Ordinary article tags only. Topic association tags are managed through Trending Topics.</p>
              </div>

              {/* Cover Image (Upload-only) */}
              <div className="pt-3 border-t border-slate-200">
                <CoverImageUpload
                  url={coverImageUrl}
                  file={coverImageFile}
                  disabled={!coverUploadEnabled || mediaStatusQuery.isLoading}
                  disabledText={coverUploadStatusText}
                  disabledDetail={coverUploadStatusDetail}
                  onChangeFile={(f) => {
                    setCoverUploadOk(false);
                    setCoverUploadError(null);
                    setCoverImageFile(f);
                    if (f) void uploadSelectedCover(f);
                  }}
                  onRemove={() => {
                    if (effectiveId && (!editorialAccess.isFounder || originalStatusRef.current !== 'published')) {
                      const message = !editorialAccess.isFounder
                        ? 'Only Founder can remove an existing cover image. The cover was kept.'
                        : 'Cover removal is available only for existing published articles. The cover was kept.';
                      setCoverUploadError(message);
                      toast.error(message);
                      return;
                    }
                    setCoverImageFile(null);
                    rememberCoverSelection(null);
                    setCoverUploadOk(false);
                    setCoverUploadError(null);
                  }}
                  onChooseFromLibrary={() => setCoverMediaLibraryOpen(true)}
                />
                {isUploadingCover && <div className="mt-1 text-[11px] text-slate-500">Uploading…</div>}
                {!isUploadingCover && coverUploadOk && coverImageUrl ? (
                  <div className="mt-1 text-[11px] text-slate-600">Uploaded</div>
                ) : null}
                {!isUploadingCover && coverUploadError ? (
                  <div className="mt-1 text-[11px] text-red-600">{coverUploadError}</div>
                ) : null}
              </div>

              {(userRole==='founder') && (
                <div className="pt-2 border-t border-slate-200">
                  <div className="text-sm font-semibold mb-2">Founder Override</div>
                  <label className="flex items-center gap-2 text-xs">
                    <input type="checkbox" checked={founderOverride} onChange={e=> setFounderOverride(e.target.checked)} /> Enable Force Publish
                  </label>
                  {founderOverride && <div className="text-xs text-red-600 mt-1">Publishing will ignore language issues.</div>}
                </div>
              )}
            </div>
          </div>

          <div className="card p-4">
            <div className="flex items-center justify-between gap-3 mb-3">
              <div className="text-sm font-semibold">Quality Tools</div>
              <button
                type="button"
                className="text-xs text-slate-600 hover:text-slate-900 underline"
                onClick={() => setQualityToolsCollapsed((v) => !v)}
              >
                {qualityToolsCollapsed ? 'Show' : 'Minimize'}
              </button>
            </div>
            {!qualityToolsCollapsed && <Accordion items={accordionItems} />}
          </div>
        </aside>
      </div>

      <PreviewModal
        open={previewOpen}
        onClose={() => setPreviewOpen(false)}
        article={{
          title: previewDraft.title,
          slug: previewDraft.slug,
          summary: previewDraft.summary,
          content: previewDraft.content,
          coverImageUrl: coverImageUrl || undefined,
          category,
          editorialType: category === 'editorial' ? editorialType : undefined,
          pulseDialogue: category === PULSE_DIALOGUE_CATEGORY
            ? {
                ...buildPulseDialoguePayload(pulseDialogue),
                contributor: selectedPulseContributor || undefined,
              }
            : undefined,
          authorByline: category !== PULSE_DIALOGUE_CATEGORY ? authorByline : undefined,
          language: previewLanguage,
          status,
          scheduledAt,
          tags,
        }}
      />

      <MediaLibrarySelector
        open={coverMediaLibraryOpen}
        mode="image"
        title="Choose Cover Image"
        actionLabel="Use as Cover"
        onClose={() => setCoverMediaLibraryOpen(false)}
        onSelect={chooseCoverFromMediaLibrary}
      />

      {publishSuccess && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-md rounded-lg border border-slate-200 bg-white p-4 shadow-lg">
            <div className="text-sm font-semibold text-slate-900">
              {publishSuccess.syncResults ? 'Published and synced' : 'Published ✅ (Translations pending)'}
            </div>
            <div className="mt-1 text-xs text-slate-600">
              {publishSuccess.id ? `Article ID: ${publishSuccess.id}` : 'Article published'}
            </div>
            {publishSuccess.syncResults ? (
              <div className="mt-3 rounded border border-slate-200 bg-slate-50 p-3">
                <div className="text-xs font-semibold text-slate-900">Sync Results</div>
                <div className="mt-2 space-y-1 text-[11px] text-slate-700">
                  {(['en', 'hi', 'gu'] as const).map((code) => (
                    <div key={`publish-sync-${code}`}>{publishSuccess.syncResults?.[code] || `${code.toUpperCase()} needs refresh`}</div>
                  ))}
                </div>
              </div>
            ) : null}
            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  const url = publishSuccess.viewUrl;
                  setPublishSuccess(null);
                  if (url) window.open(url, '_blank', 'noreferrer');
                }}
              >
                View Live
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  const id = publishSuccess.id;
                  setPublishSuccess(null);
                  const qs = new URLSearchParams();
                  qs.set('status', 'published');
                  if (id) qs.set('highlight', String(id));
                  navigate(`/admin/articles?${qs.toString()}`);
                }}
              >
                Go to Manage News
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  resetToNewArticle();
                }}
              >
                New Article
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmModal
        open={!!confirmState}
        title={confirmState?.title || ''}
        description={confirmState?.description}
        confirmLabel={confirmState?.confirmLabel}
        cancelLabel={confirmState?.cancelLabel}
        onCancel={() => { setConfirmState(null); publishFlowInFlightRef.current = false; }}
        onConfirm={() => confirmState?.onConfirm()}
      />

      {/* Optional helpful banner on missing backend route */}
      {mutation.isError && (mutation.error as any)?.response?.status === 404 && (
        <div className="mb-3 rounded-lg border border-amber-300 bg-amber-50 text-amber-900 px-3 py-2 text-sm">
          Backend route missing (articles). Check backend deployment.
        </div>
      )}

      {lifecycleMessage && (
        <div role="alert" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <div>{lifecycleMessage}</div>
          {mutation.isError && <div className="mt-1">Your unsaved edits are kept. Autosave is paused. Review the latest state before explicitly saving remaining changes.</div>}
          {currentArticleRecord?.status && <div className="mt-1">Latest status: {currentArticleRecord.status}</div>}
          {(effectiveId || mutationTargetIdRef.current || createPermissionDeniedRef.current) && (
            <button type="button" className="mt-2 underline" disabled={refreshingArticle || mutation.isPending}
              onClick={() => { autosavePausedRef.current = true; void refreshLatestPreservingEdits(); }}>
              {refreshingArticle ? 'Refreshing...' : createPermissionDeniedRef.current ? 'Refresh permissions' : 'Refresh latest state'}
            </button>
          )}
        </div>
      )}

      {/* Sticky action bar */}
      <div className="fixed bottom-0 left-0 right-0 z-40 border-t border-slate-200 bg-white/95 backdrop-blur">
        <div className="max-w-5xl mx-auto px-4 py-3 flex items-center justify-between gap-4">
          <div className="text-sm text-slate-600 flex items-center gap-2">
            <span
              className={
                autosaveFailed
                  ? 'text-red-700 font-medium'
                  : (isDirty ? 'text-slate-700 font-medium' : 'text-green-700')
              }
            >
              {saveStatusText}
            </span>
            {autosaveFailed && (
              <button
                type="button"
                className="text-xs underline text-red-700"
                disabled={mutation.isPending || needsLatestRefresh || refreshingArticle || currentArticleRecord?.status === 'deleted'}
                onClick={() => {
                  setAutosaveFailed(false);
                  setAutosaveError(null);
                  saveKindRef.current = 'manual';
                  saveDraft();
                }}
                title={autosaveError || undefined}
              >Retry</button>
            )}
          </div>
          <div className="flex items-center gap-2">
            {(effectiveId && translationStatus === 'failed') && (
              <button
                type="button"
                onClick={() => triggerAutomaticTranslationJob('regenerate')}
                className="btn-secondary"
                disabled={!canGenerateTranslations || automaticTranslationMutation.isPending || isSaving || isPublishing}
              >
                {automaticTranslationMutation.isPending ? 'Retrying…' : 'Retry Translation'}
              </button>
            )}
            <button type="button" onClick={saveDraft} className="btn-secondary" disabled={isSaving || isPublishing || mutation.isPending || automaticTranslationMutation.isPending || needsLatestRefresh || refreshingArticle || (!effectiveId && !editorialAccess.canCreateNews) || currentArticleRecord?.status === 'deleted'}>{editingPublished ? 'Save Update' : 'Save Draft'}</button>
            <button
              type="button"
              onClick={() => openPreviewForLanguage(language)}
              className="btn-secondary"
              disabled={!previewEnabled}
              title={!previewEnabled ? 'Add Title and Content to preview' : undefined}
            >Preview</button>
            {!editingPublished && <span className="inline-flex" title={publishTooltip}>
              <button
                type="button"
                onClick={() => { void beginPublishFlow(); }}
                className="btn"
                disabled={!canPublish || isSaving || isPublishing || automaticTranslationMutation.isPending}
              >
                {isPublishing ? 'Publishing…' : 'Publish'}
              </button>
            </span>}
          </div>
        </div>
      </div>
    </form>
  );
};
