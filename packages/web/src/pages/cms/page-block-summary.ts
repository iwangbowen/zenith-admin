import type { CmsPageBlock } from '@zenith/shared/cms';

function displayText(value: unknown, fallback = ''): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : fallback;
}

/** 区块摘要（列表卡片展示用） */
export function blockSummary(block: CmsPageBlock): string {
  const p = block.props;
  switch (block.type) {
    case 'hero':
      return displayText(p.title);
    case 'richtext':
      return displayText(p.html)
        .replace(/<[^>]*>/g, '')
        .slice(0, 40);
    case 'image':
      return displayText(p.imageAlt, p.imageDecorative ? '装饰图片' : '图片内容');
    case 'content-list': {
      const count = typeof p.count === 'number' && p.count > 0 ? p.count : 5;
      return `${displayText(p.title)}（${displayText(p.mode, 'latest')} × ${count}）`;
    }
    case 'columns':
      return `${Array.isArray(p.items) ? p.items.length : 0} 列`;
    case 'widget-ref':
      return `页面部件 #${displayText(p.widgetId, '未选择')} · ${displayText(p.rendererKey, 'list-sidebar')}`;
    default:
      return '';
  }
}
