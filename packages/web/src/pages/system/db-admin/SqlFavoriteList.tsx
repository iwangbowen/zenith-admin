import { Button, Empty, List, Popconfirm, SideSheet, Space, Spin, Tag, Typography } from '@douyinfe/semi-ui';
import { ArrowRight, Bookmark, BookmarkPlus, Pencil, Trash2 } from 'lucide-react';
import type { DbQueryFavorite } from '@zenith/shared/ops';

interface Props {
  open: boolean;
  loading: boolean;
  favorites: DbQueryFavorite[];
  onClose: () => void;
  onCreate: () => void;
  onLoad: (favorite: DbQueryFavorite) => void;
  onEdit: (favorite: DbQueryFavorite) => void;
  onDelete: (id: number) => void | Promise<unknown>;
}

export function SqlFavoriteList(props: Readonly<Props>) {
  const { open, loading, favorites, onClose, onCreate, onLoad, onEdit, onDelete } = props;
  return (
    <SideSheet
      title={
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingRight: 8 }}>
          <Space>
            <Bookmark size={16} />
            <span>SQL 收藏夹</span>
          </Space>
          <Button type="primary" size="small" icon={<BookmarkPlus size={13} />} onClick={onCreate}>
            收藏当前 SQL
          </Button>
        </div>
      }
      visible={open}
      onCancel={onClose}
      width={500}
    >
      <Spin spinning={loading}>
        {favorites.length === 0 && !loading && (
          <Empty title="暂无收藏" description="在控制台执行 SQL 后可点击「收藏」保存常用语句" />
        )}
        <List
          dataSource={favorites}
          renderItem={(fav) => (
            <List.Item
              key={fav.id}
              style={{ padding: '10px 4px', borderBottom: '1px solid var(--semi-color-border)' }}
              main={
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 600, marginBottom: 2, display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {fav.name}
                    </span>
                    {fav.tags.map((tag) => (
                      <Tag key={tag} size="small" color="blue">
                        {tag}
                      </Tag>
                    ))}
                  </div>
                  {fav.description && (
                    <Typography.Text type="tertiary" size="small" style={{ display: 'block', marginBottom: 4 }}>
                      {fav.description}
                    </Typography.Text>
                  )}
                  <Typography.Text
                    ellipsis={{ rows: 2 }}
                    style={{
                      fontFamily: 'monospace',
                      fontSize: 12,
                      color: 'var(--semi-color-text-2)',
                      whiteSpace: 'pre',
                    }}
                  >
                    {fav.sql}
                  </Typography.Text>
                </div>
              }
              extra={
                <Space style={{ flexShrink: 0, marginLeft: 8 }}>
                  <Button
                    size="small"
                    type="primary"
                    theme="borderless"
                    icon={<ArrowRight size={14} />}
                    onClick={() => onLoad(fav)}
                  >
                    加载
                  </Button>
                  <Button size="small" theme="borderless" icon={<Pencil size={14} />} onClick={() => onEdit(fav)} />
                  <Popconfirm title="确定删除这条收藏？" onConfirm={() => void onDelete(fav.id)}>
                    <Button size="small" theme="borderless" type="danger" icon={<Trash2 size={14} />} />
                  </Popconfirm>
                </Space>
              }
            />
          )}
        />
      </Spin>
    </SideSheet>
  );
}
