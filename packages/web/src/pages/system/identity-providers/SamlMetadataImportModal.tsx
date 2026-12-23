import { useEffect, useState } from 'react';
import { Input, TextArea, Toast, Typography } from '@douyinfe/semi-ui';
import { identityProviderContract } from '@zenith/shared/identity';
import type { TenantIdentityProvider } from '@zenith/shared/identity';
import AppModal from '@/components/AppModal';
import { ModalFooter } from '@/components/ModalFooter';
import { api } from '@/lib/contract-query';

const { Text } = Typography;

interface SamlMetadataImportModalProps {
  readonly provider: TenantIdentityProvider | null;
  readonly onClose: () => void;
  readonly onImported: () => void;
}

/** 导入 IdP SAML Metadata：XML 粘贴或 URL 获取二选一，导入后覆盖 Issuer / SSO URL / 签名证书 */
export default function SamlMetadataImportModal({
  provider,
  onClose,
  onImported,
}: Readonly<SamlMetadataImportModalProps>) {
  const [metadataUrl, setMetadataUrl] = useState('');
  const [metadataXml, setMetadataXml] = useState('');
  const [error, setError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!provider) return;
    setMetadataUrl('');
    setMetadataXml('');
    setError(undefined);
  }, [provider]);

  const submit = async () => {
    if (!provider || submitting) return;
    const url = metadataUrl.trim();
    const xml = metadataXml.trim();
    if (!url === !xml) {
      setError('请填写 Metadata URL 或粘贴 Metadata XML 其中之一');
      return;
    }
    setSubmitting(true);
    setError(undefined);
    try {
      await api(
        identityProviderContract.importSamlMetadata,
        {
          params: { id: provider.id },
          body: xml ? { metadataXml: xml } : { metadataUrl: url },
        },
        { silent: true },
      );
      Toast.success('SAML Metadata 导入成功');
      onImported();
      onClose();
    } catch (err) {
      setError((err instanceof Error && err.message) || 'SAML Metadata 导入失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AppModal
      title={provider ? `导入 IdP Metadata · ${provider.name}` : '导入 IdP Metadata'}
      visible={!!provider}
      onCancel={onClose}
      width={680}
      footer={
        <ModalFooter
          onCancel={onClose}
          onOk={submit}
          okText="导入"
          loading={submitting}
          disabled={!metadataUrl.trim() && !metadataXml.trim()}
        />
      }
    >
      <Text type="tertiary" size="small" style={{ display: 'block', marginBottom: 12 }}>
        填写 IdP Metadata URL，或直接粘贴 XML。导入会覆盖当前身份源的 Issuer、SSO URL 与签名证书；Metadata
        内含多张签名证书时会全部保留，用于证书轮换过渡。
      </Text>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div>
          <Text strong style={{ display: 'block', marginBottom: 4 }}>
            Metadata URL
          </Text>
          <Input
            value={metadataUrl}
            onChange={(value) => {
              setMetadataUrl(value);
              if (error) setError(undefined);
            }}
            placeholder="https://idp.example.com/saml/metadata"
            disabled={!!metadataXml.trim()}
          />
        </div>
        <div>
          <Text strong style={{ display: 'block', marginBottom: 4 }}>
            Metadata XML
          </Text>
          <TextArea
            value={metadataXml}
            onChange={(value) => {
              setMetadataXml(value);
              if (error) setError(undefined);
            }}
            placeholder="<md:EntityDescriptor xmlns:md='urn:oasis:names:tc:SAML:2.0:metadata' ...>"
            rows={8}
            disabled={!!metadataUrl.trim()}
          />
        </div>
        {error ? (
          <div role="alert" style={{ color: 'var(--semi-color-danger)', fontSize: 13 }}>
            {error}
          </div>
        ) : null}
      </div>
    </AppModal>
  );
}
