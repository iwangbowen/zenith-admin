import { Space, Tag } from '@douyinfe/semi-ui';
import type { TreeNodeData } from '@douyinfe/semi-ui/lib/es/tree';
import { Pin } from 'lucide-react';
import { WIKI_DOC_STATUS_LABELS, type WikiDocTreeNode } from '@zenith/shared/wiki';
import { WIKI_DOC_STATUS_TAG_COLOR } from '../wiki-tag-colors';

/** Wiki 文档树数据转换（原 WikiDocCenterPage.tsx 内嵌）。 */
/** 阅读视图剥离正文首个 H1：头部已渲染 doc.title，模板与种子正文多以 `# 标题` 开头 */
export function stripLeadingH1(content: string): string {
  return content.replace(/^\s*#[^#\n].*(\r?\n|$)/, (match) => (match.endsWith('\n') ? '' : ''));
}

export function toTreeData(nodes: WikiDocTreeNode[], renderNodeActions?: (node: WikiDocTreeNode) => React.ReactNode): TreeNodeData[] {
  return nodes.map((n) => ({
    key: String(n.id),
    value: n.id,
    // label 是 JSX，Semi 默认按 label 过滤永远匹配不到；搜索经 treeNodeFilterProp 走这里的纯文本
    titleText: n.title,
    label: (
      <span className="wiki-tree-label">
        <Space spacing={4} className="wiki-tree-label-main">
          {n.isPinned ? <Pin size={12} style={{ color: 'var(--semi-color-warning)', flexShrink: 0 }} /> : null}
          <span>{n.title}</span>
          {n.status !== 'published' ? (
            <Tag size="small" color={WIKI_DOC_STATUS_TAG_COLOR[n.status]}>{WIKI_DOC_STATUS_LABELS[n.status]}</Tag>
          ) : null}
        </Space>
        {renderNodeActions ? (
          // 阻止冒泡：点操作菜单不应选中/展开节点
          <span
            className="wiki-tree-node-actions"
            role="presentation"
            onClick={(e) => e.stopPropagation()}
          >
            {renderNodeActions(n)}
          </span>
        ) : null}
      </span>
    ),
    children: n.children?.length ? toTreeData(n.children, renderNodeActions) : undefined,
  }));
}

export function collectTreeDocIds(nodes: WikiDocTreeNode[]): number[] {
  return nodes.flatMap((node) => [node.id, ...collectTreeDocIds(node.children ?? [])]);
}

/** 目录树转移动目标选择数据（纯文本 label，排除自身子树防环） */
export function toMoveTreeData(nodes: WikiDocTreeNode[], excludeId: number): TreeNodeData[] {
  return nodes
    .filter((n) => n.id !== excludeId)
    .map((n) => ({
      key: String(n.id),
      value: n.id,
      label: n.title,
      children: n.children?.length ? toMoveTreeData(n.children, excludeId) : undefined,
    }));
}
