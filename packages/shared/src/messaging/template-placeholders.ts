export const NOTIFICATION_TEMPLATE_PLACEHOLDER = /\{\{\s*(\w+)\s*\}\}/g;

export function getNotificationTemplatePlaceholders(...texts: string[]): string[] {
  return [
    ...new Set(
      texts.flatMap((text) => Array.from(text.matchAll(NOTIFICATION_TEMPLATE_PLACEHOLDER), (match) => match[1])),
    ),
  ];
}

export function getMissingNotificationTemplateValues(
  required: readonly string[],
  values?: Readonly<Record<string, string>>,
): string[] {
  return required.filter((name) => !values || !Object.hasOwn(values, name) || !values[name]?.trim());
}
