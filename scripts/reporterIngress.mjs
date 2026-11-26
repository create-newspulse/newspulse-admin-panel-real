import { allowedOperation, consistentReporterTargets, hasReporterProof, reporterContract as contract, reporterNamespace, runtimeRoot } from './reporterRoutes.mjs';

const buildHeader = 'X-NP-Reporter-Build';
const binding = Symbol.for('newspulse.reporter.local-ingress.v1');
const unavailable = () => new Error('Reporter ingress unavailable.');
const localOrigin = value => typeof value === 'string' && /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):[1-9]\d*$/.test(value)
  && URL.canParse(value) && new URL(value).origin === value;

function verifiedIngress(admin, backend) {
  const env = process.env, gate = process[binding], pin = env.REPORTER_RUNTIME_EXPECTED_BUILD;
  if (env.VERCEL || env.VERCEL_ENV || env.RENDER || [env.NEWS_PULSE_DEPLOYMENT, env.NEWS_PULSE_ENV].some(v => /^(prod|production)$/i.test(v || '')) ||
      env.VITE_COMMUNITY_REPORTER_CONTRACT !== 'phase5ab' || !localOrigin(admin) || !localOrigin(backend) || admin === backend ||
      env.VITE_REPORTER_PHASE5E1_ADMIN_ORIGIN !== admin || env.VITE_REPORTER_PHASE5E1_VERIFIED_ORIGIN !== backend ||
      !consistentReporterTargets(env, backend) ||
      !/^sha256:[a-f0-9]{64}$/.test(pin || '') || !gate || gate.buildId !== pin || gate.origin !== backend ||
      !Number.isSafeInteger(gate.expiresAt) || gate.expiresAt <= Date.now() || typeof gate.dispatch !== 'function') throw unavailable();
  return gate;
}

function attested(res, pin) {
  return !res.redirected && !(res.status >= 300 && res.status < 400) &&
    [null, '0'].includes(res.headers.get('Age')) && res.headers.get(buildHeader) === pin &&
    res.headers.get('X-NP-Reporter-Contract') === contract &&
    ['Cache-Control', 'CDN-Cache-Control', 'Surrogate-Control'].every(key =>
      res.headers.get(key)?.toLowerCase().split(',').some(v => v.trim() === 'no-store'));
}

function reply(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store',
    'CDN-Cache-Control': 'no-store', 'Surrogate-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(body));
}

async function bodyOf(req) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 128 * 1024) throw unavailable();
    chunks.push(chunk);
  }
  if (!bytes) return undefined;
  if (String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') throw unavailable();
  const text = Buffer.concat(chunks).toString('utf8');
  const data = JSON.parse(text);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw unavailable();
  return text;
}

export function reporterMiddleware(admin, backend) {
  return async function guard(req, res, next) {
    const raw = req.url || '', [path] = raw.split('?');
    if (!/^\/(?:api|admin-api|settings)(?:\/|$)/i.test(path)) return next();
    let clean;
    try { clean = decodeURIComponent(path); } catch { return reply(res, 400, { ok: false }); }
    if (/\\|\/\/|(?:^|\/)\.{1,2}(?:\/|$)|%/.test(clean)) return reply(res, 400, { ok: false });
    if (!reporterNamespace(clean)) return next();
    if (!path.startsWith(runtimeRoot + '/') || clean !== path) return reply(res, 503, { ok: false, code: 'REPORTER_RUNTIME_UNAVAILABLE' });
    const suffix = path.slice(runtimeRoot.length), method = req.method;
    const probe = method === 'GET' && raw === runtimeRoot + '/contract';
    if (!probe && !allowedOperation(method, suffix)) return reply(res, 404, { ok: false, code: 'REPORTER_OPERATION_UNKNOWN' });
    if (method !== 'GET' && path !== raw) return reply(res, 400, { ok: false });
    let submitted = false;
    try {
      const gate = verifiedIngress(admin, backend), pin = gate.buildId;
      if (req.headers.host !== new URL(admin).host || (req.headers.origin && req.headers.origin !== admin) ||
          (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') ||
          (!probe && req.headers['x-np-reporter-build'] !== pin) ||
          (!['GET', 'HEAD'].includes(method) && req.headers.origin !== admin)) throw unavailable();
      const verify = () => { if (verifiedIngress(admin, backend) !== gate || gate.buildId !== pin) throw unavailable(); };
      const common = { cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(8000) };
      const proof = await gate.dispatch(runtimeRoot + '/contract', { ...common, method: 'GET', headers: { Accept: 'application/json' } });
      if (proof.status !== 200 || !attested(proof, pin)) throw unavailable();
      const doc = await proof.json();
      if (!hasReporterProof(doc, pin)) throw unavailable();
      verify();
      if (probe) {
        res.setHeader(buildHeader, pin); res.setHeader('X-NP-Reporter-Contract', contract);
        return reply(res, 200, doc);
      }
      const headers = { Accept: 'application/json', [buildHeader]: pin };
      if (req.headers.authorization) headers.Authorization = req.headers.authorization;
      const cookies = String(req.headers.cookie || '').split(';').map(s => s.trim()).filter(s => /^np_admin=/.test(s));
      if (cookies.length > 1) throw unavailable();
      if (cookies.length) headers.Cookie = cookies[0];
      const body = method === 'GET' ? undefined : await bodyOf(req);
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      // The backend permits an applying rebuild. This Admin only implements preview.
      if (suffix.endsWith('/contacts/rebuild') && (path !== raw || !body ||
          JSON.stringify(JSON.parse(body)) !== '{"dryRun":true}')) throw unavailable();
      verify();
      // dispatch must check the entire live pool before it serializes or forwards each frame.
      submitted = method !== 'GET';
      const receipt = await gate.dispatch(raw, { ...common, method, headers, body });
      if (!attested(receipt, pin)) throw unavailable();
      const result = await receipt.json();
      verify();
      return reply(res, receipt.status, result);
    } catch {
      return reply(res, submitted ? 502 : 503, { ok: false, code: submitted ? 'REPORTER_RESULT_UNCONFIRMED' : 'REPORTER_RUNTIME_UNAVAILABLE' });
    }
  };
}

export function reporterPlugin(admin, backend) {
  const mount = server => { server.middlewares.use(reporterMiddleware(admin, backend)); };
  return { name: 'verified-admin-reporter-ingress', configureServer: mount, configurePreviewServer: mount };
}
