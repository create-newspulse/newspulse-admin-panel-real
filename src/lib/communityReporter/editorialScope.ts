const draft = (value: unknown) => typeof value === 'string' && value.trim().toLowerCase() === 'draft';
type ScopeFields = { status?: unknown; reviewStatus?: unknown; previousStatus?: unknown; portalDraftPrivate?: unknown };

// Editorial DTOs do not all carry the stored private marker or an ethics flag.
// Reject contradictory evidence; publicationStatus describes the CMS article, not this scope.
export function hasPrivateDraftEvidence(row: ScopeFields) {
  return (row.portalDraftPrivate != null && row.portalDraftPrivate !== false) ||
    draft(row.status) || draft(row.reviewStatus) || (row.portalDraftPrivate !== false && draft(row.previousStatus));
}

export function isEditorialSubmission(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row: ScopeFields = value;
  return [row.status, row.reviewStatus].some(s => typeof s === 'string' && s.trim() !== '') && !hasPrivateDraftEvidence(row);
}

export class EditorialScopeError extends Error {}

export function requireEditorialSubmission(value: unknown): void {
  if (!isEditorialSubmission(value)) throw new EditorialScopeError('Editorial submission unavailable.');
}
