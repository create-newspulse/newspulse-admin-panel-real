// No hosted ingress has been independently verified for the Reporter contract.
export default function handler(_req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('CDN-Cache-Control', 'no-store');
  return res.status(503).json({ ok: false, code: 'REPORTER_RUNTIME_UNAVAILABLE' });
}
