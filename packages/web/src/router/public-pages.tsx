import { Suspense } from 'react';
import { useAuth } from '@/hooks/useAuth';
import PageLoading from '@/components/PageLoading';
import LoginPage from '@/pages/login/LoginPage';
import {
  EnterpriseCallbackPage,
  OAuth2AuthorizePage,
  OAuth2LogoutPage,
  OAuthCallbackPage,
  PaymentLinkPublicPage,
  PublicAiChatPage,
  PublicDashboardPage,
  PublicDriveSharePage,
  ResetPasswordPage,
  SamlAuthorizePage,
  SamlLogoutPage,
} from '@/lib/lazy-public-pages';

const routeFallback = <PageLoading inline />;

export function LoginFormRoute() {
  const { login, verifyMfaLogin, register } = useAuth();
  return (
    <Suspense fallback={routeFallback}>
      <LoginPage onLogin={login} onVerifyMfa={verifyMfaLogin} onRegister={register} />
    </Suspense>
  );
}

export function ResetPasswordRoute() {
  return (
    <Suspense fallback={routeFallback}>
      <ResetPasswordPage />
    </Suspense>
  );
}

export function OAuthCallbackRoute() {
  return (
    <Suspense fallback={routeFallback}>
      <OAuthCallbackPage />
    </Suspense>
  );
}

export function EnterpriseCallbackRoute() {
  return (
    <Suspense fallback={routeFallback}>
      <EnterpriseCallbackPage />
    </Suspense>
  );
}

export function OAuth2AuthorizeRoute() {
  return (
    <Suspense fallback={routeFallback}>
      <OAuth2AuthorizePage />
    </Suspense>
  );
}

export function OAuth2LogoutRoute() {
  return (
    <Suspense fallback={routeFallback}>
      <OAuth2LogoutPage />
    </Suspense>
  );
}

export function SamlAuthorizeRoute() {
  return (
    <Suspense fallback={routeFallback}>
      <SamlAuthorizePage />
    </Suspense>
  );
}

export function SamlLogoutRoute() {
  return (
    <Suspense fallback={routeFallback}>
      <SamlLogoutPage />
    </Suspense>
  );
}

export function PaymentLinkRoute() {
  return (
    <Suspense fallback={routeFallback}>
      <PaymentLinkPublicPage />
    </Suspense>
  );
}

export function PublicReportRoute() {
  return (
    <Suspense fallback={routeFallback}>
      <PublicDashboardPage />
    </Suspense>
  );
}

export function PublicAiChatRoute() {
  return (
    <Suspense fallback={routeFallback}>
      <PublicAiChatPage />
    </Suspense>
  );
}

export function PublicDriveRoute() {
  return (
    <Suspense fallback={routeFallback}>
      <PublicDriveSharePage />
    </Suspense>
  );
}
