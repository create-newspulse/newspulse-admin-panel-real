import { useEffect, useState, type PropsWithChildren } from 'react';
import { useAuth } from '@/context/AuthContext';
import AdminModuleRoute from '@/components/AdminModuleRoute';
import { RequireRole } from '@/routes/guards';
import { isReporterContractReady, reporterContractUnavailable, reporterIsFounder, verifyReporterHost } from '@/lib/communityReporter/phase5Contract';
import { useAdminEffectiveAccess } from '@/hooks/useAdminEffectiveAccess';
import AdminBootstrapLoader from '@/components/AdminBootstrapLoader';
import Denied from '@/pages/Denied';

function VerifiedDesk({ children }: PropsWithChildren) {
  const [ready, setReady] = useState<boolean | null>(null);
  useEffect(() => {
    const request = new AbortController();
    verifyReporterHost(request.signal).then(ok => { if (!request.signal.aborted) setReady(ok); },
      () => { if (!request.signal.aborted) setReady(false); });
    return () => request.abort();
  }, []);
  return ready ? <>{children}</> : <p role="status">{ready === null ? 'Checking Reporter availability…' : reporterContractUnavailable}</p>;
}

function ReporterAccess({ portal, children }: PropsWithChildren<{ portal?: boolean }>) {
  const { user } = useAuth();
  const founder = reporterIsFounder(user?.role);
  const access = useAdminEffectiveAccess({ user, enabled: !founder });
  if (!founder && access.isLoading) return <AdminBootstrapLoader />;
  if (!founder && (access.error || access.backendAccess?.community_reporter_queue?.allowed !== true ||
    (portal && access.backendAccess?.reporter_portal_admin?.allowed !== true))) {
    return <Denied message="Reporter access could not be confirmed for this account." />;
  }
  return <VerifiedDesk>{children}</VerifiedDesk>;
}

export default function ReporterAreaRoute({ management, portal, children }: PropsWithChildren<{ management?: boolean; portal?: boolean }>) {
  const { user } = useAuth();
  const content = isReporterContractReady()
    ? <ReporterAccess key={JSON.stringify([user?.id, user?._id, user?.email, user?.role])} portal={portal}>{children}</ReporterAccess>
    : <p role="status">{reporterContractUnavailable}</p>;
  const restricted = management || portal ? <RequireRole allow={['founder', 'admin']}>{content}</RequireRole> : content;
  return <AdminModuleRoute moduleKey="community_reporter_queue">
    {portal ? <AdminModuleRoute moduleKey="reporter_portal_admin">{restricted}</AdminModuleRoute> : restricted}
  </AdminModuleRoute>;
}
