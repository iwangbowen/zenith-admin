import { lazy, useState, useEffect } from 'react';
import { Navigate } from '@/lib/router';
import { useAuth } from '@/hooks/useAuth';
import { usePreferences } from '@/hooks/usePreferences';
import { hasPostLoginHome, clearPostLoginHome } from '@/lib/post-login';
import { adminShellRoutes } from '@/lib/shell-prefetch';
import PageLoading from '@/components/PageLoading';

const ProfilePage = lazy(() => import('@/pages/profile/ProfilePage'));
const AnnouncementsPage = lazy(() => import('@/pages/announcements/AnnouncementsPage'));
const InboxPage = lazy(() => import('@/pages/inbox/InboxPage'));
const GlobalSearchPage = lazy(() => import('@/pages/search/GlobalSearchPage'));
const ForbiddenPage = lazy(() => import('@/pages/forbidden/ForbiddenPage'));

function DashboardRoute() {
  const [DashboardPage] = useState(adminShellRoutes.dashboard.resolve);
  return <DashboardPage />;
}

function HomeEntry() {
  const { preferences, ready } = usePreferences();
  const [postLogin] = useState(hasPostLoginHome);
  useEffect(() => {
    if (ready) clearPostLoginHome();
  }, [ready]);
  const homePath = (preferences.homePath ?? '/').trim();
  const safeTarget = homePath.startsWith('/') && !homePath.startsWith('//') && homePath !== '/' && !homePath.startsWith('/login');
  if (postLogin && !ready) {
    return <PageLoading inline />;
  }
  if (postLogin && safeTarget) {
    return <Navigate to={homePath} replace />;
  }
  return <DashboardRoute />;
}

export function AdminHomeRoute() {
  return <HomeEntry />;
}

export function AdminProfileRoute() {
  const { user, logout } = useAuth();
  if (!user) return <PageLoading inline />;
  return <ProfilePage user={user} onLogout={logout} />;
}

export function AdminAnnouncementsRoute() {
  return <AnnouncementsPage />;
}

export function AdminInboxRoute() {
  return <InboxPage />;
}

export function AdminSearchRoute() {
  return <GlobalSearchPage />;
}

export function AdminForbiddenRoute() {
  return <ForbiddenPage />;
}
