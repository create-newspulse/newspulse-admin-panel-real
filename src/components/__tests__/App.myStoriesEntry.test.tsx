import type { PropsWithChildren } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '@/App';

const session = vi.hoisted(() => ({
  role: null as 'founder' | 'editor' | null,
  resolved: false, queue: false, accessLoading: false, mustChangePassword: false,
  proof: vi.fn(async () => true), desk: vi.fn(),
}));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({
  isReady: true, isLoading: false, isRestoring: false, isSessionResolved: session.resolved,
  isAuthenticated: !!session.role, user: session.role ? { id: 'fixture', role: session.role, mustChangePassword: session.mustChangePassword } : null,
}) }));
vi.mock('@/hooks/useAdminEffectiveAccess', () => ({ useAdminEffectiveAccess: ({ enabled }: { enabled: boolean }) => ({
  isLoading: enabled && session.accessLoading,
  backendAccess: enabled ? { community_reporter_queue: { allowed: session.queue, visible: true } } : {},
}) }));
vi.mock('@/lib/communityReporter/phase5Contract', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/communityReporter/phase5Contract')>(),
  isReporterContractReady: () => true, verifyReporterHost: session.proof,
}));
vi.mock('@/pages/community/MyCommunityStories', () => ({ default: () => { session.desk(); return <h1>Desk fixture</h1>; } }));
vi.mock('@/pages/auth/SimpleLogin', () => ({ default: () => <p>Login fixture</p> }));
vi.mock('@/pages/NotFound', () => ({ default: () => <p>Not found fixture</p> }));
vi.mock('@/components/LockCheckWrapper', () => ({ default: ({ children }: PropsWithChildren) => children }));
vi.mock('@/context/AITrainingInfoContext', () => ({ AITrainingInfoProvider: ({ children }: PropsWithChildren) => children }));
vi.mock('@/context/PublishFlagContext', () => ({ PublishFlagProvider: ({ children }: PropsWithChildren) => children }));
vi.mock('@/context/DarkModeContext', () => ({ useDarkMode: () => ({ isDark: false }) }));
vi.mock('@/components/Navbar', () => ({ default: () => null }));
vi.mock('@/components/OwnerBar', () => ({ default: () => null }));
vi.mock('@/components/Breadcrumbs', () => ({ default: () => null }));
vi.mock('@/components/GlobalCommandPalette', () => ({ default: () => null }));

function Location() {
  const { pathname, search, hash } = useLocation();
  return <output data-testid="location">{pathname}{search}{hash}</output>;
}
function entry(url: string) {
  const tree = <MemoryRouter initialEntries={[url]}><Location /><App /></MemoryRouter>;
  const view = render(tree);
  return () => view.rerender(<MemoryRouter initialEntries={[url]}><Location /><App /></MemoryRouter>);
}
beforeEach(() => {
  Object.assign(session, { role: null, resolved: false, queue: false, accessLoading: false, mustChangePassword: false });
  vi.clearAllMocks();
});
afterEach(() => { cleanup(); sessionStorage.removeItem('np_admin_password_changed'); });

describe.each(['/community/my-stories', '/admin/community/my-stories'])('Desk entry at %s', path => {
  it.each(['founder', 'editor'] as const)('requires the server-mandated password change before proof for %s', async role => {
    Object.assign(session, { role, resolved: true, queue: true, mustChangePassword: true });
    sessionStorage.setItem('np_admin_password_changed', 'true');
    entry(path);
    const account = role === 'founder' ? '/admin/founder/my-account' : '/admin/my-account';
    expect(screen.getByTestId('location')).toHaveTextContent(`${account}#change-password`);
    expect(session.proof).not.toHaveBeenCalled();
    expect(session.desk).not.toHaveBeenCalled();
  });
  it.each(['founder', 'editor'] as const)('waits for session and applicable access before mounting for %s', async role => {
    const url = `${path}?page=1#desk`;
    const update = entry(url);
    expect(screen.getByText('Loading News Pulse Admin')).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent(url);
    expect(session.proof).not.toHaveBeenCalled();
    expect(session.desk).not.toHaveBeenCalled();

    Object.assign(session, { resolved: true, role, accessLoading: role === 'editor' });
    update();
    if (role === 'editor') {
      expect(screen.getByText('Loading News Pulse Admin')).toBeInTheDocument();
      expect(session.proof).not.toHaveBeenCalled();
      expect(session.desk).not.toHaveBeenCalled();
      Object.assign(session, { accessLoading: false, queue: true });
      update();
    }
    expect(await screen.findByRole('heading', { name: 'Desk fixture' })).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent(url);
    expect(session.proof).toHaveBeenCalled();
  });

  it.each(['signed out', 'queue denied'])('keeps the desk unmounted when restoration resolves: %s', async outcome => {
    const update = entry(path);
    expect(screen.getByText('Loading News Pulse Admin')).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent(path);
    session.resolved = true;
    if (outcome === 'queue denied') session.role = 'editor';
    update();
    expect(await screen.findByText(outcome === 'signed out' ? 'Login fixture' : 'Access Denied')).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent(outcome === 'signed out' ? '/login' : path);
    expect(session.proof).not.toHaveBeenCalled();
    expect(session.desk).not.toHaveBeenCalled();
  });
});

it.each([['/login', 'Login fixture'], ['/community/my-stories-extra', 'Not found fixture']])(
  'does not introduce a wait or a Desk alias at %s', (path, expected) => {
    entry(path);
    expect(screen.getByText(expected)).toBeInTheDocument();
    expect(session.proof).not.toHaveBeenCalled();
    expect(session.desk).not.toHaveBeenCalled();
  },
);
