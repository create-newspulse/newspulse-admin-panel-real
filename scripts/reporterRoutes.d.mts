export const runtimeRoot: string;
export const reporterContract: string;
export const reporterCapabilities: readonly string[];
export function hasReporterProof(doc: unknown, pin: string): boolean;
export function consistentReporterTargets(env: Readonly<Record<string, string | undefined>>, backend: string): boolean;
export function allowedOperation(method: string, path: string): boolean;
export function reporterNamespace(pathname: string): boolean;
