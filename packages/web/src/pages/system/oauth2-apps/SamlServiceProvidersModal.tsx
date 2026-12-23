import { useEffect, useState } from 'react';
import { Button, Input, Select, TextArea, Toast, Typography } from '@douyinfe/semi-ui';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import {
  SAML_NAME_ID_FORMAT_LABELS,
  SAML_NAME_ID_FORMATS,
  type SamlNameIdFormat,
  type SamlServiceProvider,
} from '@zenith/shared/open-platform';
import { AppModal } from '@/components/AppModal';
import { ModalFooter } from '@/components/ModalFooter';
import {
  useDeleteSamlServiceProvider,
  useImportSamlServiceProviderMetadata,
  useSamlServiceProviders,
  useSaveSamlServiceProvider,
} from '@/hooks/queries/oauth2-apps';
import { renderEnabledStatusTag } from '@/utils/table-columns';
import { confirmDanger } from '@/utils/confirm';

const { Text } = Typography;

interface SamlServiceProvidersModalProps {
  readonly visible: boolean;
  readonly canManage: boolean;
  readonly onClose: () => void;
}

interface SamlFormState {
  name: string;
  code: string;
  entityId: string;
  acsUrlsText: string;
  sloUrl: string;
  nameIdFormat: SamlNameIdFormat;
  remark: string;
}

const EMPTY_FORM: SamlFormState = {
  name: '',
  code: '',
  entityId: '',
  acsUrlsText: '',
  sloUrl: '',
  nameIdFormat: 'emailAddress',
  remark: '',
};

function toFormState(item: SamlServiceProvider): SamlFormState {
  return {
    name: item.name,
    code: item.code,
    entityId: item.entityId,
    acsUrlsText: item.acsUrls.join('\n'),
    sloUrl: item.sloUrl ?? '',
    nameIdFormat: item.nameIdFormat,
    remark: item.remark ?? '',
  };
}

/** SAML IdP 服务提供方（SP）管理弹窗：登记 SP EntityID、ACS URL、SLO 地址并启停 */
export default function SamlServiceProvidersModal({
  visible,
  canManage,
  onClose,
}: Readonly<SamlServiceProvidersModalProps>) {
  const listQuery = useSamlServiceProviders(visible);
  const saveMutation = useSaveSamlServiceProvider();
  const deleteMutation = useDeleteSamlServiceProvider();
  const importMutation = useImportSamlServiceProviderMetadata();
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState<SamlFormState>(EMPTY_FORM);
  const [metadataXml, setMetadataXml] = useState('');

  useEffect(() => {
    if (!visible) {
      setEditingId(null);
      setForm(EMPTY_FORM);
      setMetadataXml('');
    }
  }, [visible]);

  const providers = listQuery.data?.list ?? [];

  const resetForm = () => {
    setEditingId(null);
    setForm(EMPTY_FORM);
  };

  const startEdit = (item: SamlServiceProvider) => {
    setEditingId(item.id);
    setForm(toFormState(item));
  };

  const handleSave = async () => {
    if (!canManage) return;
    const acsUrls = form.acsUrlsText
      .split(/\r?\n/)
      .map((item) => item.trim())
      .filter(Boolean);
    if (!form.name.trim() || !form.code.trim() || !form.entityId.trim() || acsUrls.length === 0) {
      Toast.warning('请填写名称、编码、SP EntityID 与至少一个 ACS URL');
      return;
    }
    const values = {
      name: form.name.trim(),
      code: form.code.trim(),
      entityId: form.entityId.trim(),
      acsUrls,
      sloUrl: form.sloUrl.trim(),
      nameIdFormat: form.nameIdFormat,
      remark: form.remark.trim(),
    };
    try {
      await saveMutation.mutateAsync({ id: editingId ?? undefined, values });
      Toast.success(editingId ? 'SAML 服务提供方已更新' : 'SAML 服务提供方已创建');
      resetForm();
    } catch (err) {
      Toast.error(err instanceof Error && err.message ? err.message : '保存失败');
    }
  };

  const handleDelete = (item: SamlServiceProvider) => {
    if (!canManage) return;
    confirmDanger({
      title: `确认删除 SAML 服务提供方「${item.name}」？`,
      content: '删除后该 SP 将无法通过 Zenith 完成单点登录。',
      onOk: () => {
        void deleteMutation
          .mutateAsync({ params: { id: item.id } })
          .then(() => {
            Toast.success('已删除');
            if (editingId === item.id) resetForm();
          })
          .catch((err: Error) => Toast.error(err.message || '删除失败'));
      },
    });
  };

  const handleImportMetadata = async () => {
    if (!canManage || !metadataXml.trim()) return;
    try {
      const imported = await importMutation.mutateAsync({
        body: {
          metadataXml: metadataXml.trim(),
          name: form.name.trim() || undefined,
          code: form.code.trim() || undefined,
        },
      });
      Toast.success(`已导入 SP：${imported.name}`);
      setMetadataXml('');
      resetForm();
    } catch (err) {
      Toast.error(err instanceof Error && err.message ? err.message : 'SP Metadata 导入失败');
    }
  };

  return (
    <AppModal
      title="SAML 服务提供方"
      visible={visible}
      onCancel={onClose}
      width={860}
      footer={
        <ModalFooter
          onCancel={onClose}
          cancelText="关闭"
          onOk={handleSave}
          okText={editingId ? '保存修改' : '新增服务提供方'}
          loading={saveMutation.isPending}
          disabled={!canManage}
        />
      }
    >
      <Text type="tertiary" style={{ display: 'block', marginBottom: 12 }}>
        IdP Metadata：/api/saml/idp/metadata；SSO 地址：/api/saml/idp/sso；SLO 地址：/api/saml/idp/slo。 请先在 SP
        侧登记 IdP Metadata，再在此登记 SP 的 EntityID 与 ACS URL。
      </Text>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 16 }}>
        {listQuery.isLoading ? (
          <Text type="tertiary">加载中…</Text>
        ) : providers.length === 0 ? (
          <Text type="tertiary">暂未登记 SAML 服务提供方</Text>
        ) : (
          providers.map((item) => (
            <div
              key={item.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                padding: '8px 12px',
                border: '1px solid var(--semi-color-border)',
                borderRadius: 'var(--semi-border-radius-medium)',
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Text strong>{item.name}</Text>
                  {renderEnabledStatusTag(item.status)}
                  <Text type="tertiary" size="small">
                    {item.code}
                  </Text>
                </div>
                <Text type="tertiary" size="small" style={{ display: 'block', wordBreak: 'break-all' }}>
                  EntityID：{item.entityId}
                </Text>
                <Text type="tertiary" size="small" style={{ display: 'block', wordBreak: 'break-all' }}>
                  ACS：{item.acsUrls.join('，')}
                </Text>
              </div>
              <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                <Button
                  size="small"
                  theme="borderless"
                  icon={<Pencil size={14} />}
                  disabled={!canManage}
                  onClick={() => startEdit(item)}
                >
                  编辑
                </Button>
                <Button
                  size="small"
                  theme="borderless"
                  type="danger"
                  icon={<Trash2 size={14} />}
                  disabled={!canManage}
                  onClick={() => handleDelete(item)}
                >
                  删除
                </Button>
              </div>
            </div>
          ))
        )}
      </div>

      <div
        style={{
          marginBottom: 16,
          padding: 12,
          border: '1px dashed var(--semi-color-border)',
          borderRadius: 'var(--semi-border-radius-medium)',
        }}
      >
        <Text strong style={{ display: 'block', marginBottom: 6 }}>
          从 SP Metadata XML 导入
        </Text>
        <Text type="tertiary" size="small" style={{ display: 'block', marginBottom: 8 }}>
          粘贴 SP 的 EntityDescriptor XML，自动解析 EntityID、ACS URL、SLO URL 与 NameIDFormat； 上方已填写的名称 /
          编码会作为导入覆盖项。
        </Text>
        <TextArea
          value={metadataXml}
          disabled={!canManage}
          onChange={setMetadataXml}
          placeholder="<md:EntityDescriptor entityID='https://sp.example.com/metadata'>...</md:EntityDescriptor>"
          rows={4}
        />
        <Button
          style={{ marginTop: 8 }}
          loading={importMutation.isPending}
          disabled={!canManage || !metadataXml.trim()}
          onClick={() => void handleImportMetadata()}
        >
          导入 SP Metadata
        </Button>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
        <Text strong>{editingId ? '编辑服务提供方' : '新增服务提供方'}</Text>
        <Button size="small" theme="borderless" icon={<Plus size={14} />} disabled={!canManage} onClick={resetForm}>
          清空表单
        </Button>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
        <div>
          <Text strong style={{ display: 'block', marginBottom: 4 }}>
            名称
          </Text>
          <Input
            value={form.name}
            disabled={!canManage}
            onChange={(value) => setForm((prev) => ({ ...prev, name: value }))}
            placeholder="例如：内部 Wiki"
          />
        </div>
        <div>
          <Text strong style={{ display: 'block', marginBottom: 4 }}>
            编码
          </Text>
          <Input
            value={form.code}
            disabled={!canManage}
            onChange={(value) => setForm((prev) => ({ ...prev, code: value }))}
            placeholder="例如：internal_wiki"
          />
        </div>
        <div style={{ gridColumn: '1 / -1' }}>
          <Text strong style={{ display: 'block', marginBottom: 4 }}>
            SP EntityID
          </Text>
          <Input
            value={form.entityId}
            disabled={!canManage}
            onChange={(value) => setForm((prev) => ({ ...prev, entityId: value }))}
            placeholder="https://sp.example.com/saml/metadata"
          />
        </div>
        <div style={{ gridColumn: '1 / -1' }}>
          <Text strong style={{ display: 'block', marginBottom: 4 }}>
            ACS URL（每行一个）
          </Text>
          <TextArea
            value={form.acsUrlsText}
            disabled={!canManage}
            onChange={(value) => setForm((prev) => ({ ...prev, acsUrlsText: value }))}
            placeholder="https://sp.example.com/saml/acs"
            rows={3}
          />
        </div>
        <div>
          <Text strong style={{ display: 'block', marginBottom: 4 }}>
            SLO URL
          </Text>
          <Input
            value={form.sloUrl}
            disabled={!canManage}
            onChange={(value) => setForm((prev) => ({ ...prev, sloUrl: value }))}
            placeholder="https://sp.example.com/saml/slo"
          />
        </div>
        <div>
          <Text strong style={{ display: 'block', marginBottom: 4 }}>
            NameID 格式
          </Text>
          <Select
            value={form.nameIdFormat}
            disabled={!canManage}
            style={{ width: '100%' }}
            optionList={SAML_NAME_ID_FORMATS.map((value) => ({
              value,
              label: SAML_NAME_ID_FORMAT_LABELS[value],
            }))}
            onChange={(value) => setForm((prev) => ({ ...prev, nameIdFormat: value as SamlNameIdFormat }))}
          />
        </div>
        <div style={{ gridColumn: '1 / -1' }}>
          <Text strong style={{ display: 'block', marginBottom: 4 }}>
            备注
          </Text>
          <Input
            value={form.remark}
            disabled={!canManage}
            onChange={(value) => setForm((prev) => ({ ...prev, remark: value }))}
            placeholder="可选"
          />
        </div>
      </div>
    </AppModal>
  );
}
