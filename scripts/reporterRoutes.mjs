export const runtimeRoot = '/api/reporter-runtime/v1';
export const reporterContract = 'np.community-reporter.v1';
export const reporterCapabilities = Object.freeze(['immutable-submitting-account', 'revocable-reporter-sessions',
  'owner-only-unsubmitted-drafts', 'idempotent-first-draft', 'explicit-final-ethics',
  'idempotent-editorial-handoff', 'authorized-multilingual-publication']);
export function hasReporterProof(doc, pin) {
  return doc?.ok === true && doc.contract === reporterContract && doc.buildId === pin &&
    Array.isArray(doc.capabilities) && reporterCapabilities.every(c => doc.capabilities.includes(c));
}
export function consistentReporterTargets(env, backend) {
  return ['VITE_ADMIN_API_BASE', 'VITE_ADMIN_API_BASE_URL', 'VITE_API_URL'].every(k => !env[k] || env[k] === '/admin-api') &&
    ['VITE_ADMIN_API_TARGET', 'VITE_DEV_PROXY_TARGET', 'VITE_BACKEND_ORIGIN', 'VITE_ADMIN_API_ORIGIN', 'VITE_ADMIN_API_URL',
      'VITE_BACKEND_URL', 'VITE_API_BASE_URL', 'VITE_PROXY_TARGET', 'ADMIN_BACKEND_URL', 'NP_REAL_BACKEND', 'BACKEND_URL']
      .every(k => !env[k] || env[k] === backend);
}
const desk = '/admin/community-reporter/';
const operations = new Map();
function allow(method, prefix, suffixes) {
  const paths = operations.get(method) ?? new Set();
  for (const suffix of suffixes.split(' ')) paths.add(prefix + suffix);
  operations.set(method, paths);
}
allow('GET', desk, 'queue submissions submissions/:id contacts contacts/removed contacts/:id contacts/:id/stories journalist-applications');
allow('POST', desk, 'submissions/:id/decision submissions/:id/trash submissions/:id/restore network/profiles/:id/notes contacts/rebuild contacts/:id/reassign-stories contacts/:id/remove-from-directory contacts/:id/restore journalist-applications/:id/verify journalist-applications/:id/reject reporters/:id/status');
allow('PATCH', desk, 'contacts/:id submissions/:id/reporter-feedback');
allow('DELETE', desk, 'submissions/:id/permanent contacts/:id/permanent');
allow('GET', '/admin/community/', 'stats my-stories');

export function allowedOperation(method, path) {
  return /^\/[A-Za-z0-9/-]+$/.test(path) &&
    operations.get(method)?.has(path.replace(/\/[a-f0-9]{24}(?=\/|$)/gi, '/:id')) === true;
}

// Match the API namespace, not a reporter-related word inside an unrelated CMS slug.
export function reporterNamespace(pathname) {
  const path = pathname.split('?')[0].replace(/^(?:\/(?:api|admin-api|admin-proxy|admin|public))+(?=\/|$)/i, '');
  return /^\/(?:community(?:-reporter)?|reporter-(?:runtime|portal|auth|directory)|journalists|feature-toggles|founder\/feature-toggles|settings\/community-reporter)(?:\/|$)/i.test(path);
}
