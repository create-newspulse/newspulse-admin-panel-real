export function StoryDeskPager({ page, pages, onPage }: {
  page: number; pages: number; onPage: (page: number) => void;
}) {
  return <nav aria-label="Story pages" className="flex items-center gap-4 text-sm">
    <button className="rounded border px-3 py-1 disabled:opacity-50" disabled={page === 1}
      onClick={() => onPage(Math.max(1, Math.min(pages, page - 1)))}>Previous</button>
    <span>{page > pages ? 'This page no longer exists' : `Page ${page} of ${pages}`}</span>
    <button className="rounded border px-3 py-1 disabled:opacity-50" disabled={page >= pages}
      onClick={() => onPage(page + 1)}>Next</button>
  </nav>;
}
