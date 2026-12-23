import type { CmsVocabulary } from '@zenith/shared/cms';

export const mockCmsVocabularies: CmsVocabulary[] = [];
export function resetMockCmsTaxonomy() {
  mockCmsVocabularies.length = 0;
}
