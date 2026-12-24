import { Banner } from '@douyinfe/semi-ui';
import AppModal from '@/components/AppModal';
import { JsonEditor } from '@/components/JsonEditor';

interface IotTslImportModalProps {
  visible: boolean;
  value: string;
  loading: boolean;
  onChange: (value: string) => void;
  onCancel: () => void;
  onOk: () => void;
}

export default function IotTslImportModal({
  visible,
  value,
  loading,
  onChange,
  onCancel,
  onOk,
}: Readonly<IotTslImportModalProps>) {
  return (
    <AppModal
      title="导入 TSL（全量替换）"
      visible={visible}
      onCancel={onCancel}
      onOk={onOk}
      okButtonProps={{ loading }}
      width={640}
      closeOnEsc
    >
      <Banner
        type="warning"
        closeIcon={null}
        style={{ marginBottom: 12 }}
        description="导入将全量替换当前产品的属性、服务与事件定义，请先导出备份。"
      />
      <JsonEditor value={value} onChange={onChange} height={280} aria-label="物模型 TSL JSON" />
    </AppModal>
  );
}
