import type { InternalAxiosRequestConfig } from 'axios';
import { allowedOperation, reporterNamespace, runtimeRoot } from '../../../scripts/reporterRoutes.mjs';
import { expectedReporterBuild, reporterContractUnavailable } from './phase5Contract';

function pathOf(input: string) {
  const url = new URL(input, 'http://localhost');
  return decodeURIComponent(url.pathname);
}

export function rejectOtherReporterTransport(input: string) {
  if (reporterNamespace(pathOf(input))) throw new Error(reporterContractUnavailable);
}

export function reporterAdminRequest(cfg: InternalAxiosRequestConfig, token: () => string | null) {
  const input = cfg.url || '';
  if (!reporterNamespace(pathOf(input))) return false;
  const path = '/admin' + (input.startsWith('/') ? input : '/' + input);
  if (!allowedOperation((cfg.method || 'GET').toUpperCase(), path)) throw new Error(reporterContractUnavailable);
  const pin = expectedReporterBuild();
  cfg.baseURL = window.location.origin;
  cfg.url = runtimeRoot + path;
  cfg.withCredentials = true;
  cfg.headers.set('X-NP-Reporter-Build', pin);
  const bearer = token();
  if (bearer) cfg.headers.set('Authorization', `Bearer ${bearer}`);
  return true;
}
