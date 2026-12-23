import { getNotificationTemplatePlaceholders } from '../messaging/template-placeholders';
import type { ANALYTICS_CAMPAIGN_CHANNELS } from './constants';

export { getMissingNotificationTemplateValues as getMissingAnalyticsCampaignTemplateVariables } from '../messaging/template-placeholders';

export function getAnalyticsCampaignTemplateRequirements({
  channel,
  title,
  subject,
  content,
  landingUrl,
}: {
  channel: (typeof ANALYTICS_CAMPAIGN_CHANNELS)[number];
  title?: string;
  subject?: string;
  content: string;
  landingUrl?: string | null;
}) {
  if (channel === 'webhook') return { templateVariables: [], missingLandingUrl: false };
  const placeholders = getNotificationTemplatePlaceholders(title ?? subject ?? '', content);
  return {
    templateVariables: placeholders.filter(
      (name) => name !== 'name' && name !== 'shortUrl' && !(channel === 'sms' && name === 'title'),
    ),
    missingLandingUrl: placeholders.includes('shortUrl') && !landingUrl,
  };
}
