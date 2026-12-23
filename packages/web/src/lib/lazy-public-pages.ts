import { lazy } from 'react';

export const ResetPasswordPage = lazy(() => import('@/pages/reset-password/ResetPasswordPage'));
export const OAuthCallbackPage = lazy(() => import('@/pages/oauth/OAuthCallbackPage'));
export const EnterpriseCallbackPage = lazy(() => import('@/pages/oauth/EnterpriseCallbackPage'));
export const OAuth2AuthorizePage = lazy(() => import('@/pages/oauth2/OAuth2AuthorizePage'));
export const OAuth2LogoutPage = lazy(() => import('@/pages/oauth2/OAuth2LogoutPage'));
export const SamlAuthorizePage = lazy(() => import('@/pages/saml/SamlAuthorizePage'));
export const SamlLogoutPage = lazy(() => import('@/pages/saml/SamlLogoutPage'));
export const PaymentLinkPublicPage = lazy(() => import('@/pages/payment/PaymentLinkPublicPage'));
export const PublicDashboardPage = lazy(() => import('@/pages/report/PublicDashboardPage'));
export const PublicAiChatPage = lazy(() => import('@/pages/public-ai-chat/PublicAiChatPage'));
export const PublicDriveSharePage = lazy(() => import('@/pages/drive/public/PublicSharePage'));
