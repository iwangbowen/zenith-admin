import { useState } from 'react';
import { Button, Space, TextArea, Toast, Typography } from '@douyinfe/semi-ui';
import type { BodyOf, OutputOf } from '@zenith/shared/core';
import { fileStorageConfigContract, isStorageCorsOrigin } from '@zenith/shared/platform';
import { AppModal } from '@/components/AppModal';
import { useUpdateUploadCorsOrigins } from '@/hooks/queries/file-storage-configs';

const { Text } = Typography;

interface UploadCorsOriginsEditorProps {
  destination: BodyOf<typeof fileStorageConfigContract.readUploadCorsRules>;
  snapshot: OutputOf<typeof fileStorageConfigContract.readUploadCorsRules>;
  serviceLevel: boolean;
  reloading: boolean;
  onReload: () => void;
  onClose: () => void;
  onSaved: () => void;
}

export function UploadCorsOriginsEditor({
  destination,
  snapshot,
  serviceLevel,
  reloading,
  onReload,
  onClose,
  onSaved,
}: Readonly<UploadCorsOriginsEditorProps>) {
  const [entries, setEntries] = useState(() => snapshot.rules.map((rule) => rule.origins.join('\n')));
  const mutation = useUpdateUploadCorsOrigins();
  const busy = mutation.isPending || reloading;
  const retainedCount = entries.filter((entry) => entry.trim()).length;

  const save = async () => {
    const origins = entries.map((entry) => [
      ...new Set(
        entry
          .split(/\r?\n/)
          .map((value) => value.trim())
          .filter(Boolean),
      ),
    ]);
    if (retainedCount > snapshot.ruleLimit) {
      Toast.warning(`最多可保存 ${snapshot.ruleLimit} 条 CORS 规则。`);
      return;
    }
    const invalidIndex = origins.findIndex((values, index) =>
      values.some((value) => !snapshot.rules[index]?.origins.includes(value) && !isStorageCorsOrigin(value)),
    );
    if (invalidIndex !== -1) {
      Toast.warning(`规则 ${invalidIndex + 1} 存在无效来源。请使用 https://app.example.com 这样的格式。`);
      return;
    }
    const result = await mutation
      .mutateAsync({ body: { destination, revision: snapshot.revision, origins } })
      .catch(() => undefined);
    if (!result) return;
    if (result.changed) Toast.success('CORS 来源已更新');
    onSaved();
  };

  return (
    <AppModal
      visible
      closeOnEsc
      maskClosable={false}
      title="编辑 CORS 来源域名"
      width={660}
      okText="保存到云端"
      confirmLoading={mutation.isPending}
      okButtonProps={{ disabled: retainedCount === 0 || busy }}
      onOk={() => void save()}
      onCancel={() => {
        if (!mutation.isPending) onClose();
      }}
    >
      <Space vertical align="start" spacing={12} style={{ width: '100%' }}>
        <Text type="secondary">
          每行填写一个带协议的来源，例如 https://app.example.com 或
          http://localhost:5373。清空一条规则的来源可将它移除，至少保留一条规则。
          {serviceLevel ? '保存后立即作用于此存储账号的 Blob 服务及所有容器。' : '保存后立即应用到当前 Bucket。'}
        </Text>
        {entries.map((entry, index) => {
          const rule = snapshot.rules[index];
          return (
            <div className="upload-cors-editor-rule" key={index}>
              <label htmlFor={`upload-cors-origins-${index}`}>
                <Text strong>规则 {index + 1}的允许来源</Text>
              </label>
              <Text type="secondary" size="small">
                {rule
                  ? [
                      rule.methods.join('、'),
                      rule.allowedHeaders.length ? `请求头 ${rule.allowedHeaders.join('、')}` : '',
                      rule.exposedHeaders.length ? `暴露头 ${rule.exposedHeaders.join('、')}` : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')
                  : '新建 PUT 直传规则'}
              </Text>
              <TextArea
                id={`upload-cors-origins-${index}`}
                rows={Math.min(6, Math.max(2, entry.split('\n').length))}
                value={entry}
                disabled={busy}
                onChange={(value) => setEntries((current) => current.map((old, i) => (i === index ? value : old)))}
              />
              {rule && !entry.trim() && (
                <Text type="warning" size="small">
                  保存时移除此规则
                </Text>
              )}
              {!rule && (
                <Button
                  size="small"
                  type="tertiary"
                  disabled={busy}
                  onClick={() => setEntries((current) => current.filter((_, i) => i !== index))}
                >
                  移除新规则
                </Button>
              )}
            </div>
          );
        })}
        <Space spacing={8} wrap>
          <Button
            size="small"
            disabled={busy || retainedCount >= snapshot.ruleLimit || entries.length >= 100}
            onClick={() => setEntries((current) => [...current, ''])}
          >
            新增直传规则
          </Button>
          <Button size="small" disabled={mutation.isPending} loading={reloading} onClick={onReload}>
            重新读取云端规则
          </Button>
        </Space>
      </Space>
    </AppModal>
  );
}
