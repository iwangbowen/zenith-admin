import { FormPasswordInput } from '@/components/PasswordInput';
/**
 * 站点编辑 SideSheet（8 个 Tab：基础信息 / SEO 与推送 / 审核与 Webhook / 扩展模型 /
 * 内容策略 / 主题与图片 / 模板与主题 / 备案与备注）。
 *
 * 组件常驻挂载（visible 控制显隐），与拆分前 Form 生命周期一致：
 * keepDOM 保证非激活 Tab 字段仍挂载，切换标签不丢值、validate 全量生效。
 * settings JSONB ⇄ 表单字段的映射在 site-form-mapping.ts（有单测锁定）。
 */
import React, { useEffect, useRef, useState } from 'react';
import ModalFooter from '@/components/ModalFooter';
import {
  Banner,
  Button,
  Col,
  ColorPicker,
  Form,
  Input,
  InputNumber,
  Row,
  Select,
  SideSheet,
  Switch,
  Tabs,
  TabPane,
  TextArea,
  Toast,
  Typography,
  withField,
} from '@douyinfe/semi-ui';
import type { FormApi } from '@douyinfe/semi-ui/lib/es/form/interface';
import { usePermission } from '@/hooks/usePermission';
import {
  useAllCmsModels,
  useAllCmsSites,
  useCmsSiteTemplateHealth,
  useCmsThemeSettingsSchema,
  useCmsThemeTemplates,
  useCmsThemes,
  useSaveCmsSite,
  useUploadCmsResource,
} from '@/hooks/queries/cms';
import { useWorkflowDefinitionList } from '@/hooks/queries/workflow-definitions';
import {
  CMS_RESOURCE_URI_PREFIX,
  CMS_STATIC_MODES,
  CMS_STATIC_MODE_LABELS,
  CMS_TWITTER_CARDS,
  CMS_TWITTER_CARD_LABELS,
} from '@zenith/shared/cms';
import type {
  CmsInvalidTemplateRef,
  CmsModelField,
  CmsSite,
  CmsThemeSettingField,
  CmsHomeSection,
  CmsModelDisplay,
} from '@zenith/shared/cms';
import { cmsHomeSectionsSchema, cmsModelDisplaysSchema } from '@zenith/shared/cms';
import {
  EMPTY_TEMPLATE_DEFAULTS,
  SITE_FORM_CREATE_DEFAULTS,
  buildSiteFormInitValues,
  buildSiteSavePayload,
  templateDefaultsFromSettings,
} from './site-form-mapping';
import type { TemplateDefaultsState } from './site-form-mapping';
import { siteIndentOptions } from './site-tree-utils';
import { storeCmsSiteId } from '../CmsSiteSelect';
import { CmsModelFieldControl } from '../model-field-renderer';
import { FormSliderInput } from '@/components/SliderInput';
import { FormStatusRadioGroup } from '@/components/FormStatusRadioGroup';
import ColorPickerInput from '@/components/ColorPickerInput';
import SiteImageInput from './SiteImageInput';
import { usePreparedSiteImages } from './usePreparedSiteImages';
import { saveSiteWithPreparedImages } from './site-image-save';
import HomeSectionsEditor from './HomeSectionsEditor';
import ModelDisplaysEditor from './ModelDisplaysEditor';
import ThemeWidgetSlotsEditor from './ThemeWidgetSlotsEditor';
import CmsConfigurationNotice from '../CmsConfigurationNotice';
import CmsWorkbenchPreview from '../CmsWorkbenchPreview';

/** 主题色表单控件：Semi ColorPicker 封装，值为颜色字符串（留空用主题默认） */
const FormThemeColorPicker = withField(ColorPickerInput);
const FormSiteImageInput = withField(SiteImageInput);

/** 失效模板引用的人类可读描述（健康检查 Banner 用） */
function describeInvalidRef(ref: CmsInvalidTemplateRef): string {
  const prefix = ref.source === 'channel' && ref.channelName ? `栏目「${ref.channelName}」` : '';
  const suffix = ref.source === 'content' && ref.count ? `（${ref.count} 条内容）` : '';
  return `${prefix}${ref.location}「${ref.template}」${suffix}`;
}

/** 站点扩展模型字段控件（值写入 extend.{name}，与内容编辑页保持一致的渲染规则） */
function SiteModelFieldControl({ field, siteId }: Readonly<{ field: CmsModelField; siteId?: number }>) {
  const f = `extend.${field.name}`;
  const rules = field.required ? [{ required: true, message: `请填写${field.label}` }] : undefined;
  const common = { field: f, label: field.label, labelWidth: 140, rules, placeholder: field.placeholder ?? undefined };
  return <CmsModelFieldControl field={field} common={common} siteId={siteId} />;
}

interface SiteEditSheetProps {
  readonly open: boolean;
  readonly initialSection?: string;
  readonly focusBlockId?: string;
  /** 编辑中的站点；null = 新建 */
  readonly site: CmsSite | null;
  readonly onClose: () => void;
}

export default function SiteEditSheet({
  open,
  site: initialSite,
  onClose,
  initialSection,
  focusBlockId,
}: Readonly<SiteEditSheetProps>) {
  const { hasPermission } = usePermission();
  // useEditModal 例外：受控子组件（打开态与编辑对象由父级持有）的多页签站点编辑工作区，
  // 主题参数 / 模板默认值 / 扩展模型为表单外受控状态；编辑对象来自父级列表行，无详情查询
  const formApi = useRef<FormApi | null>(null);
  const uploadResource = useUploadCmsResource();
  const [createdSite, setCreatedSite] = useState<CmsSite | null>(null);
  const site = initialSite ?? createdSite;
  const confirmedSite = useRef<CmsSite | null>(initialSite);
  const openKey = open ? `${initialSite?.id ?? 'new'}:${initialSection ?? ''}:${focusBlockId ?? ''}` : null;
  const preparedImages = usePreparedSiteImages(openKey);
  const [savingImages, setSavingImages] = useState(false);
  const [imageSaveError, setImageSaveError] = useState('');
  const canUploadImage = hasPermission('cms:resource:upload') && (Boolean(site) || hasPermission('cms:site:update'));
  const [activeTab, setActiveTab] = useState('basic');
  // 模板下拉跟随表单里实时选中的主题（Form 值不具备响应性，用 state 镜像）
  const [selectedTheme, setSelectedTheme] = useState('default');
  const [templateDefaults, setTemplateDefaults] = useState<TemplateDefaultsState>(EMPTY_TEMPLATE_DEFAULTS);
  // 主题参数编辑态（settings.themeConfig；动态字段名不走 Form，受控管理）
  const [themeConfig, setThemeConfig] = useState<Record<string, unknown>>({});
  // 站点扩展模型：跟随表单里实时选中的模型（Form 值不具备响应性，用 state 镜像）
  const [selectedModelId, setSelectedModelId] = useState<number | undefined>(undefined);
  const [previewSiteId, setPreviewSiteId] = useState<number>();

  const { data: allSites } = useAllCmsSites();
  const { data: themes } = useCmsThemes(site?.id);
  const { data: themeTemplates } = useCmsThemeTemplates(open ? selectedTheme : undefined, site?.id);
  const { data: themeSettingsSchema } = useCmsThemeSettingsSchema(open ? selectedTheme : undefined);
  const { data: allModels } = useAllCmsModels(site?.id);
  const siteModel = (allModels ?? []).find((m) => m.id === selectedModelId);
  const siteModelFields = siteModel?.fields ?? [];
  // 模板健康检查：按当前选中主题扫描栏目/内容级失效引用（切主题即预检）
  const { data: templateHealth } = useCmsSiteTemplateHealth(site?.id, selectedTheme, open);
  const { data: defsPage } = useWorkflowDefinitionList({ page: 1, pageSize: 100, status: 'published' });
  const publishedDefs = defsPage?.list;
  const saveMutation = useSaveCmsSite();

  // 打开时按站点（或新建默认值）初始化编辑态。
  // 用 render 期受控重置（React「adjusting state when props change」模式）而非 useEffect：
  // 保证本 commit 内后续 effect（如下方失效模板清理）读到的已是新站点的值，
  // 复现拆分前「openEdit 先设状态、再开弹窗」的时序。
  const [lastOpenKey, setLastOpenKey] = useState<string | null>(null);
  if (openKey !== lastOpenKey) {
    setLastOpenKey(openKey);
    setCreatedSite(null);
    confirmedSite.current = initialSite;
    setImageSaveError('');
    if (openKey !== null) {
      setActiveTab(initialSection === 'appearance' || initialSection === 'templates' ? initialSection : 'basic');
      if (initialSite) {
        setSelectedTheme(initialSite.theme);
        setSelectedModelId(initialSite.modelId ?? undefined);
        setTemplateDefaults(templateDefaultsFromSettings(initialSite.settings as Record<string, unknown>));
        setThemeConfig({
          ...(((initialSite.settings as Record<string, unknown>)?.themeConfig as Record<string, unknown>) ?? {}),
        });
      } else {
        setSelectedTheme('default');
        setSelectedModelId(undefined);
        setTemplateDefaults(EMPTY_TEMPLATE_DEFAULTS);
        setThemeConfig({});
      }
    }
  }

  // 主题模板清单加载后，自动清理本地编辑态中在该主题下失效的站点级模板引用（保存即生效，后端也会校验拦截）
  useEffect(() => {
    if (!open || !themeTemplates) return;
    const validList = new Set(themeTemplates.list.map((t) => t.name));
    const validDetail = new Set(themeTemplates.detail.map((t) => t.name));
    const removed: string[] = [];
    const detailByModel = Object.fromEntries(
      Object.entries(templateDefaults.detailByModel).filter(([model, v]) => {
        if (!v || validDetail.has(v)) return true;
        removed.push(`${model} 详情模板「${v}」`);
        return false;
      }),
    );
    if (templateDefaults.list && !validList.has(templateDefaults.list))
      removed.push(`列表模板「${templateDefaults.list}」`);
    if (templateDefaults.detail && !validDetail.has(templateDefaults.detail))
      removed.push(`详情模板「${templateDefaults.detail}」`);
    if (removed.length > 0) {
      setTemplateDefaults({
        list: templateDefaults.list && validList.has(templateDefaults.list) ? templateDefaults.list : null,
        detail: templateDefaults.detail && validDetail.has(templateDefaults.detail) ? templateDefaults.detail : null,
        detailByModel,
      });
      Toast.warning({
        content: `已清除 ${removed.length} 项在主题「${selectedTheme}」下失效的默认模板配置：${removed.join('、')}（保存后生效）`,
        duration: 6,
      });
    }
    // oxlint-disable-next-line react/exhaustive-deps -- 仅在主题清单变化时清理，避免编辑操作反复触发
  }, [themeTemplates, open]);

  async function handleSave(previewAfter = false) {
    let values: Record<string, unknown>;
    try {
      values = (await formApi.current?.validate()) ?? {};
    } catch {
      // 必填项（站点名称/标识）都在基础信息页，校验失败跳回该页
      setActiveTab('basic');
      return;
    }
    const home = cmsHomeSectionsSchema.safeParse(themeConfig.homeSections ?? []);
    const displays = cmsModelDisplaysSchema.safeParse(themeConfig.modelDisplays ?? []);
    if (!home.success || !displays.success) {
      Toast.warning(
        [...(!home.success ? home.error.issues : []), ...(!displays.success ? displays.error.issues : [])]
          .map((issue) => issue.message)
          .join('；'),
      );
      return;
    }
    const { payload } = buildSiteSavePayload({ values, editingRecord: site, templateDefaults, themeConfig });
    let saved: CmsSite;
    setSavingImages(true);
    setImageSaveError('');
    try {
      saved = await saveSiteWithPreparedImages({
        siteId: site?.id,
        payload,
        images: preparedImages.images,
        save: (id, values) => saveMutation.mutateAsync({ id, values }),
        upload: async (siteId, file) => {
          const resource = await uploadResource.mutateAsync({ siteId, file });
          return `${CMS_RESOURCE_URI_PREFIX}${resource.id}`;
        },
        onSaved: (record) => {
          confirmedSite.current = record;
          // 新建站点后自动切换为当前站点，避免还要回列表手动下拉切换
          if (!initialSite) {
            setCreatedSite(record);
            storeCmsSiteId(record.id);
          }
        },
        onUploaded: (key, value) => {
          preparedImages.uploaded(key, value);
          if (key === 'logo' || key === 'favicon') formApi.current?.setValue(key, value);
          else if (key.startsWith('theme:')) setThemeConfig((current) => ({ ...current, [key.slice(6)]: value }));
        },
      });
      preparedImages.clear();
    } catch (error) {
      if (confirmedSite.current && preparedImages.images.length) {
        setImageSaveError(
          `站点已保存，图片关联尚未完成。请重试保存，将继续处理原站点和已上传图片。${error instanceof Error ? ` ${error.message}` : ''}`,
        );
      }
      return;
    } finally {
      setSavingImages(false);
    }
    Toast.success('已保存，待发布');
    if (previewAfter) {
      setPreviewSiteId(saved.id);
      return;
    }
    onClose();
  }

  const formInitValues = site ? buildSiteFormInitValues(site) : SITE_FORM_CREATE_DEFAULTS;

  const listTplOptions = (themeTemplates?.list ?? []).map((t) => ({ value: t.name, label: t.label }));
  const detailTplOptions = (themeTemplates?.detail ?? []).map((t) => ({ value: t.name, label: t.label }));

  // 栏目/内容级失效引用（站点级由本地自动清理负责；这两级存在其他表，仅提示不阻断保存）
  const externalInvalidRefs = (templateHealth?.invalidRefs ?? []).filter((r) => r.source !== 'site');

  /**
   * 站点默认模板配置面板。
   *
   * 走 Form.Slot 而非自绘 label：字段名是动态的（模型 code），进不了 Form 的受控字段，
   * 但 label 列必须与同一 Tab 内其他 Form 字段对齐，Slot 会继承 Form 的 labelPosition/labelWidth。
   */
  const renderTemplateDefaults = () => {
    const cfg = templateDefaults;
    const patch = (p: Partial<TemplateDefaultsState>) => setTemplateDefaults((s) => ({ ...s, ...p }));
    return (
      <>
        <Form.Slot label="列表模板">
          <Select
            placeholder="跟随主题默认"
            value={cfg.list ?? undefined}
            onChange={(v) => patch({ list: (v as string) ?? null })}
            showClear
            style={{ width: '100%' }}
            optionList={listTplOptions}
          />
        </Form.Slot>
        <Form.Slot label="详情模板">
          <Select
            placeholder="跟随主题默认"
            value={cfg.detail ?? undefined}
            onChange={(v) => patch({ detail: (v as string) ?? null })}
            showClear
            style={{ width: '100%' }}
            optionList={detailTplOptions}
          />
        </Form.Slot>
        {(allModels ?? []).map((m) => (
          <Form.Slot label={`${m.name}详情模板`} key={m.id}>
            <Select
              placeholder="跟随详情页默认"
              value={cfg.detailByModel[m.code] ?? undefined}
              onChange={(v) => patch({ detailByModel: { ...cfg.detailByModel, [m.code]: (v as string) ?? null } })}
              showClear
              style={{ width: '100%' }}
              optionList={detailTplOptions}
            />
          </Form.Slot>
        ))}
      </>
    );
  };

  // ─── 主题参数动态表单（settingsSchema 驱动，值存 settings.themeConfig）────────
  const themeConfigPatch = (name: string, value: unknown) => setThemeConfig((c) => ({ ...c, [name]: value }));

  const renderThemeSettingControl = (field: CmsThemeSettingField) => {
    const value = themeConfig[field.name];
    switch (field.fieldType) {
      case 'switch':
        return (
          <Switch
            checked={typeof value === 'boolean' ? value : field.defaultValue === true}
            onChange={(v) => themeConfigPatch(field.name, v)}
          />
        );
      case 'number':
        return (
          <InputNumber
            value={typeof value === 'number' ? value : undefined}
            placeholder={
              field.placeholder ?? (field.defaultValue !== undefined ? `默认 ${field.defaultValue}` : undefined)
            }
            onChange={(v) => themeConfigPatch(field.name, typeof v === 'number' ? v : undefined)}
            style={{ width: 320 }}
          />
        );
      case 'home-sections':
        return (
          <HomeSectionsEditor
            focusBlockId={focusBlockId}
            siteId={site?.id}
            value={Array.isArray(value) ? (value as CmsHomeSection[]) : []}
            onChange={(next) => themeConfigPatch(field.name, next)}
            disabled={savingImages}
          />
        );
      case 'model-displays':
        return (
          <ModelDisplaysEditor
            siteId={site?.id}
            value={Array.isArray(value) ? (value as CmsModelDisplay[]) : []}
            onChange={(next) => themeConfigPatch(field.name, next)}
            disabled={savingImages}
          />
        );
      case 'select':
        return (
          <Select
            value={typeof value === 'string' ? value : undefined}
            placeholder={field.placeholder ?? '请选择'}
            showClear
            onChange={(v) => themeConfigPatch(field.name, v ?? undefined)}
            optionList={(field.options ?? []).map((o) => ({ value: o.value, label: o.label }))}
            style={{ width: 320 }}
          />
        );
      case 'textarea':
        return (
          <TextArea
            value={typeof value === 'string' ? value : ''}
            placeholder={field.placeholder}
            rows={3}
            onChange={(v) => themeConfigPatch(field.name, v)}
            style={{ width: 480, maxWidth: '100%' }}
          />
        );
      case 'color': {
        const text = typeof value === 'string' ? value : '';
        return (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Input
              value={text}
              placeholder={field.placeholder ?? '如 #1f6feb'}
              showClear
              onChange={(v) => themeConfigPatch(field.name, v)}
              style={{ width: 240 }}
            />
            <ColorPicker
              alpha={false}
              usePopover
              value={text ? ColorPicker.colorStringToValue(text) : undefined}
              onChange={(v) => themeConfigPatch(field.name, v.hex)}
            >
              <button
                type="button"
                aria-label={`${field.label}取色`}
                style={{
                  width: 32,
                  height: 32,
                  padding: 0,
                  border: '1px solid var(--semi-color-border)',
                  borderRadius: 'var(--semi-border-radius-medium)',
                  cursor: 'pointer',
                  background: text || 'transparent',
                }}
              />
            </ColorPicker>
          </div>
        );
      }
      case 'image': {
        const key = `theme:${field.name}`;
        return (
          <SiteImageInput
            value={typeof value === 'string' ? value : ''}
            imageLabel={field.label}
            siteId={site?.id}
            onChange={(next) => themeConfigPatch(field.name, next)}
            placeholder={field.placeholder}
            prepared={preparedImages.images.find((image) => image.key === key)}
            prepare={(file) => preparedImages.prepare(key, file)}
            removePrepared={() => preparedImages.remove(key)}
            disabled={savingImages}
            allowUpload={canUploadImage}
          />
        );
      }
      default:
        return (
          <Input
            value={typeof value === 'string' ? value : ''}
            placeholder={field.placeholder}
            showClear
            onChange={(v) => themeConfigPatch(field.name, v)}
            style={{ width: 320 }}
          />
        );
    }
  };

  /** 主题参数按 group 分组渲染（无 schema 的主题不显示该区域） */
  const renderThemeSettingsSections = () => {
    const schema = themeSettingsSchema ?? [];
    if (schema.length === 0) return null;
    const groups = new Map<string, CmsThemeSettingField[]>();
    for (const field of schema) {
      const key = field.group ?? '通用';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(field);
    }
    const rowStyle = { display: 'flex', alignItems: 'flex-start', gap: 12 } as const;
    const labelStyle = {
      width: 140,
      flexShrink: 0,
      textAlign: 'right',
      fontSize: 14,
      color: 'var(--semi-color-text-0)',
      lineHeight: '32px',
    } as const;
    return [...groups.entries()].map(([group, fields]) => (
      <Form.Section key={group} text={`主题专属参数 — ${group}`}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingTop: 4 }}>
          {fields.map((field) => (
            <div style={rowStyle} key={field.name}>
              <span style={labelStyle}>{field.label}</span>
              <div style={{ flex: 1 }}>
                {renderThemeSettingControl(field)}
                {field.description ? (
                  <div style={{ fontSize: 12, color: 'var(--semi-color-text-2)', marginTop: 4 }}>
                    {field.description}
                  </div>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      </Form.Section>
    ));
  };

  const renderWidgetSlotSection = () => (
    <Form.Section text="主题页面部件插槽">
      <ThemeWidgetSlotsEditor siteId={site?.id} />
    </Form.Section>
  );

  return (
    <>
      <SideSheet
        title={site ? '编辑站点' : '新增站点'}
        visible={open}
        onCancel={() => {
          if (!savingImages) onClose();
        }}
        width={720}
        closeOnEsc
        footer={
          <ModalFooter
            onCancel={() => {
              if (!savingImages) onClose();
            }}
            onOk={() => void handleSave()}
            okText={imageSaveError ? '重试保存' : '保存'}
            loading={savingImages || saveMutation.isPending}
            extra={
              <Button disabled={savingImages || saveMutation.isPending} onClick={() => void handleSave(true)}>
                保存并预览工作稿
              </Button>
            }
          />
        }
      >
        {site?.id ? <CmsConfigurationNotice siteId={site.id} kind="site" /> : null}
        {imageSaveError ? <Banner type="warning" description={imageSaveError} closeIcon={null} /> : null}
        {!initialSite && preparedImages.images.length > 0 ? (
          <Banner
            type="info"
            description={`已准备 ${preparedImages.images.length} 张图片，将在保存站点后上传；关闭窗口会放弃尚未上传的本地文件。`}
            closeIcon={null}
          />
        ) : null}
        <Form
          key={initialSite?.id ?? 'new'}
          getFormApi={(api) => {
            formApi.current = api;
          }}
          allowEmpty
          disabled={savingImages}
          initValues={formInitValues}
          labelPosition="left"
          labelWidth={100}
          onValueChange={(vals) => {
            const t = (vals as { theme?: string }).theme;
            if (t && t !== selectedTheme) setSelectedTheme(t);
          }}
        >
          {/* keepDOM（默认）保证非激活页字段仍挂载，切换标签不丢值、validate 全量生效 */}
          <Tabs collapsible="auto" type="line" activeKey={activeTab} onChange={setActiveTab}>
            <TabPane tab="基础信息" itemKey="basic">
              <Row gutter={16} style={{ paddingTop: 16 }}>
                <Col span={12}>
                  <Form.Input field="name" label="站点名称" rules={[{ required: true, message: '请输入站点名称' }]} />
                </Col>
                <Col span={12}>
                  <Form.Input
                    field="code"
                    label="站点标识"
                    disabled={!!site}
                    placeholder="小写字母/数字/中划线"
                    rules={[{ required: true, message: '请输入站点标识' }]}
                  />
                </Col>
                {!site && hasPermission('cms:site:hierarchy') ? (
                  <Col span={12}>
                    <Form.Select
                      field="parentId"
                      label="父级站点"
                      showClear
                      placeholder="留空创建根站点"
                      style={{ width: '100%' }}
                      optionList={siteIndentOptions(allSites ?? [])}
                    />
                  </Col>
                ) : null}
                <Col span={12}>
                  <Form.Input field="domain" label="绑定域名" placeholder="如 www.example.com" />
                </Col>
                <Col span={12}>
                  <Form.TagInput field="aliasDomains" label="别名域名" placeholder="回车添加" />
                </Col>
                <Col span={24}>
                  <FormSiteImageInput
                    field="logo"
                    label="站点 Logo"
                    imageLabel="站点 Logo"
                    siteId={site?.id}
                    prepared={preparedImages.images.find((image) => image.key === 'logo')}
                    prepare={(file: File) => preparedImages.prepare('logo', file)}
                    removePrepared={() => preparedImages.remove('logo')}
                    allowUpload={canUploadImage}
                    disabled={savingImages}
                  />
                </Col>
                <Col span={24}>
                  <FormSiteImageInput
                    field="favicon"
                    label="站点图标"
                    imageLabel="站点图标"
                    siteId={site?.id}
                    prepared={preparedImages.images.find((image) => image.key === 'favicon')}
                    prepare={(file: File) => preparedImages.prepare('favicon', file)}
                    removePrepared={() => preparedImages.remove('favicon')}
                    allowUpload={canUploadImage}
                    disabled={savingImages}
                    extraText="用于浏览器标签页，建议使用正方形 PNG、SVG 或 ICO 图片。"
                  />
                </Col>
                <Col span={12}>
                  <Form.Select
                    field="theme"
                    label="主题"
                    style={{ width: '100%' }}
                    optionList={(themes ?? []).map((t) => ({ value: t.code, label: t.label }))}
                  />
                </Col>
                <Col span={12}>
                  <Form.Select
                    field="staticMode"
                    label="静态化模式"
                    style={{ width: '100%' }}
                    optionList={CMS_STATIC_MODES.map((m) => ({ value: m, label: CMS_STATIC_MODE_LABELS[m] }))}
                  />
                </Col>
                <Col span={12}>
                  <Form.Switch field="isDefault" label="默认站点" extraText="未匹配到域名的请求兜底到默认站点" />
                </Col>
                <Col span={12}>
                  <FormStatusRadioGroup />
                </Col>
              </Row>
            </TabPane>
            <TabPane tab="SEO 与推送" itemKey="seo">
              <div style={{ paddingTop: 16 }}>
                <Form.Input field="title" label="SEO 标题" labelWidth={140} placeholder="站点默认 title" />
                <Form.Input field="keywords" label="SEO 关键词" labelWidth={140} placeholder="逗号分隔" />
                <Form.TextArea field="description" label="SEO 描述" labelWidth={140} rows={2} />
                <Form.TextArea
                  field="robots"
                  label="robots.txt"
                  labelWidth={140}
                  rows={3}
                  placeholder="留空使用默认规则（Allow all + Sitemap）"
                />
                <Form.Section text="搜索推送（配置后发布内容自动推送搜索引擎）">
                  <FormPasswordInput
                    field="baiduPushToken"
                    label="百度推送 Token"
                    labelWidth={140}
                    placeholder="留空或保留掩码表示不修改"
                  />
                  {site && (
                    <Form.Checkbox field="clearBaiduPushToken" noLabel>
                      清除已配置的百度推送 Token
                    </Form.Checkbox>
                  )}
                  <FormPasswordInput
                    field="indexNowKey"
                    label="IndexNow Key"
                    labelWidth={140}
                    placeholder="留空或保留掩码表示不修改"
                  />
                  {site && (
                    <Form.Checkbox field="clearIndexNowKey" noLabel>
                      清除已配置的 IndexNow Key
                    </Form.Checkbox>
                  )}
                </Form.Section>
                <Form.Section text="Social SEO">
                  <Form.Input field="twitterSite" label="Twitter/X 站点账号" labelWidth={140} placeholder="@site" />
                  <Form.Select
                    field="twitterCard"
                    label="Twitter Card"
                    labelWidth={140}
                    style={{ width: '100%' }}
                    optionList={CMS_TWITTER_CARDS.map((value) => ({ value, label: CMS_TWITTER_CARD_LABELS[value] }))}
                  />
                  <Form.Input field="socialImageAlt" label="默认社交图片说明" labelWidth={140} maxLength={255} />
                </Form.Section>
              </div>
            </TabPane>
            <TabPane tab="审核与 Webhook" itemKey="integration">
              <div style={{ paddingTop: 16 }}>
                <Form.Section text="内容审核">
                  <Form.Select
                    field="auditMode"
                    label="审核方式"
                    labelWidth={140}
                    style={{ width: '100%' }}
                    optionList={[
                      { value: 'simple', label: '简单审核（审核 Tab 通过/驳回）' },
                      { value: 'workflow', label: '工作流审核（提交后走审批流程）' },
                    ]}
                  />
                  <Form.Select
                    field="auditWorkflowDefinitionId"
                    label="审核流程"
                    labelWidth={140}
                    style={{ width: '100%' }}
                    showClear
                    placeholder="留空使用「CMS 内容审核」流程"
                    optionList={(publishedDefs ?? []).map((d) => ({ value: d.id, label: d.name }))}
                  />
                </Form.Section>
                <Form.Section text="Webhook（内容发布/下线/回收时向外部系统推送事件）">
                  <Form.Input
                    field="webhookUrl"
                    label="回调地址"
                    labelWidth={140}
                    placeholder="https://... 留空不推送"
                  />
                  <FormPasswordInput
                    field="webhookSecret"
                    label="签名密钥"
                    labelWidth={140}
                    placeholder="留空或保留掩码表示不修改"
                  />
                  {site && (
                    <Form.Checkbox field="clearWebhookSecret" noLabel>
                      清除已配置的 Webhook 签名密钥
                    </Form.Checkbox>
                  )}
                </Form.Section>
                <Form.Section text="前台防护">
                  <Form.Switch
                    field="captchaEnabled"
                    label="图形验证码"
                    labelWidth={140}
                    extraText="开启后前台游客提交评论/自定义表单需完成算术验证码（登录会员免验证）"
                  />
                </Form.Section>
                <Form.Section text="CDN 刷新（静态页更新后向 purge webhook 推送变更路径）">
                  <Form.Input
                    field="cdnPurgeUrl"
                    label="刷新回调地址"
                    labelWidth={140}
                    placeholder="https://... 留空不启用"
                  />
                  <Form.Input
                    field="cdnPurgeToken"
                    label="鉴权令牌"
                    labelWidth={140}
                    placeholder="可选；Authorization: Bearer 携带"
                  />
                  {site && (
                    <Form.Checkbox field="clearCdnPurgeToken" noLabel>
                      清除已配置的 CDN 鉴权令牌
                    </Form.Checkbox>
                  )}
                </Form.Section>
                <Form.Section text="多语言站点关联（前台输出 hreflang 与语言切换）">
                  <Form.Input field="language" label="本站语言" labelWidth={140} placeholder="如 zh-CN；留空不启用" />
                  <Form.TextArea
                    field="langLinksText"
                    label="关联站点"
                    labelWidth={140}
                    rows={3}
                    placeholder={'每行一条：语言代码=站点标识\n如 en-US=en-site'}
                  />
                </Form.Section>
              </div>
            </TabPane>
            <TabPane tab="扩展模型" itemKey="extendModel">
              <div style={{ paddingTop: 16 }}>
                <Form.Section text="站点扩展模型">
                  <Row gutter={16}>
                    <Col span={12}>
                      <Form.Select
                        field="modelId"
                        label="绑定模型"
                        labelWidth={140}
                        showClear
                        style={{ width: '100%' }}
                        placeholder="不绑定"
                        onChange={(value) => setSelectedModelId(value == null ? undefined : Number(value))}
                        optionList={(allModels ?? []).map((m) => ({ value: m.id, label: `${m.name}（${m.code}）` }))}
                        extraText="绑定后可为站点维护自定义字段，主题通过 site.extend.{字段标识} 读取"
                      />
                    </Col>
                  </Row>
                </Form.Section>
                {siteModelFields.length > 0 ? (
                  <Form.Section text={`扩展字段（${siteModel?.name}）`}>
                    <Row gutter={16}>
                      {siteModelFields.map((f) => (
                        <Col key={f.name} span={f.fieldType === 'textarea' || f.fieldType === 'richtext' ? 24 : 12}>
                          <SiteModelFieldControl field={f} siteId={site?.id} />
                        </Col>
                      ))}
                    </Row>
                  </Form.Section>
                ) : (
                  <Typography.Text type="tertiary">
                    {siteModel
                      ? '该模型未配置扩展字段，请先到「内容模型」中添加。'
                      : '选择模型后在此维护站点自定义字段。'}
                  </Typography.Text>
                )}
              </div>
            </TabPane>
            <TabPane tab="内容策略" itemKey="contentPolicy">
              <div style={{ paddingTop: 16 }}>
                <Form.Section text="编辑与回收站">
                  <Row gutter={16}>
                    <Col span={12}>
                      <Form.Switch
                        field="publishedContentEditable"
                        label="已发布内容可编辑"
                        labelWidth={160}
                        extraText="关闭后已发布内容需先下线才能修改"
                      />
                    </Col>
                    <Col span={12}>
                      <Form.InputNumber
                        field="recycleKeepDays"
                        label="回收站保留天数"
                        labelWidth={160}
                        min={0}
                        max={3650}
                        style={{ width: '100%' }}
                        extraText="超期由每日周期任务彻底删除；0 = 永久保留"
                      />
                    </Col>
                  </Row>
                </Form.Section>
                <Form.Section text="发布性能">
                  <Row gutter={16}>
                    <Col span={12}>
                      <Form.InputNumber
                        field="maxPageOnContentPublish"
                        label="重建列表页数上限"
                        labelWidth={160}
                        min={0}
                        max={1000}
                        style={{ width: '100%' }}
                        extraText="单条内容发布时最多重建栏目前 N 页；0 = 全部重建"
                      />
                    </Col>
                  </Row>
                </Form.Section>
                <Form.Section text="开放 API 发布">
                  <Form.Switch
                    field="openApiPublishEnabled"
                    label="允许开放 API 直接发布"
                    labelWidth={160}
                    extraText="开启后仍需应用具备 cms:publish scope 且授权行允许直接发布"
                  />
                </Form.Section>
                <Form.Section text="保存时自动处理">
                  <Row gutter={16}>
                    <Col span={12}>
                      <Form.Switch
                        field="autoReplaceSensitiveWords"
                        label="自动替换敏感词"
                        labelWidth={160}
                        extraText="按敏感词库替换标题/摘要/正文；命中拦截词仍会拒绝保存"
                      />
                    </Col>
                    <Col span={12}>
                      <Form.Switch
                        field="autoReplaceErrorProneWords"
                        label="自动替换易错词"
                        labelWidth={160}
                        extraText="按易错词库将常见错词替换为正确写法"
                      />
                    </Col>
                    <Col span={12}>
                      <Form.Switch
                        field="autoCoverFromBody"
                        label="正文首图作封面"
                        labelWidth={160}
                        extraText="未填写封面图时，保存自动提取正文第一张图片"
                      />
                    </Col>
                  </Row>
                </Form.Section>
              </div>
            </TabPane>
            <TabPane tab="主题与图片" itemKey="appearance">
              <div style={{ paddingTop: 16 }}>
                <Form.Section text="主题参数">
                  <Row gutter={16}>
                    <Col span={12}>
                      <FormThemeColorPicker
                        field="themePrimary"
                        label="主题色"
                        labelWidth={140}
                        allowClear
                        clearTitle="清除主题色（跟随主题默认）"
                        extraText="留空使用主题默认色"
                      />
                    </Col>
                    <Col span={12}>
                      <Form.Select
                        field="themeDark"
                        label="暗色模式"
                        labelWidth={140}
                        style={{ width: '100%' }}
                        optionList={[
                          { value: 'light', label: '仅浅色' },
                          { value: 'auto', label: '跟随系统（带切换按钮）' },
                          { value: 'dark', label: '支持切换（带切换按钮）' },
                        ]}
                      />
                    </Col>
                  </Row>
                </Form.Section>
                {renderThemeSettingsSections()}
                {renderWidgetSlotSection()}
                <Form.Section text="图片处理（编辑器/封面上传时生效）">
                  <Row gutter={16}>
                    <Col span={12}>
                      <Form.InputNumber
                        field="imageMaxWidth"
                        label="最大宽度(px)"
                        labelWidth={140}
                        min={0}
                        style={{ width: '100%' }}
                        extraText="超宽等比压缩，0 = 不限制"
                      />
                    </Col>
                    <Col span={12}>
                      <Form.Switch field="thumbEnabled" label="生成缩略图" labelWidth={140} />
                    </Col>
                  </Row>
                  <Row gutter={16}>
                    <Col span={12}>
                      <Form.InputNumber
                        field="thumbWidth"
                        label="缩略图宽度(px)"
                        labelWidth={140}
                        min={0}
                        style={{ width: '100%' }}
                        extraText="开启缩略图后生效"
                      />
                    </Col>
                  </Row>
                  <Row gutter={16}>
                    <Col span={12}>
                      <Form.Switch field="watermarkEnabled" label="文字水印" labelWidth={140} />
                    </Col>
                    <Col span={12}>
                      <Form.Input field="watermarkText" label="水印文字" labelWidth={140} placeholder="如站点名称" />
                    </Col>
                  </Row>
                  <Row gutter={16}>
                    <Col span={12}>
                      <Form.Select
                        field="watermarkPosition"
                        label="水印位置"
                        labelWidth={140}
                        style={{ width: '100%' }}
                        optionList={[
                          { value: 'northwest', label: '左上' },
                          { value: 'north', label: '上中' },
                          { value: 'northeast', label: '右上' },
                          { value: 'west', label: '左中' },
                          { value: 'center', label: '居中' },
                          { value: 'east', label: '右中' },
                          { value: 'southwest', label: '左下' },
                          { value: 'south', label: '下中' },
                          { value: 'southeast', label: '右下' },
                        ]}
                      />
                    </Col>
                    <Col span={12}>
                      <FormSliderInput
                        field="watermarkOpacity"
                        label="水印不透明度(%)"
                        labelWidth={140}
                        min={0}
                        max={100}
                        step={1}
                        suffix="%"
                        showBoundary
                        aria-label="水印不透明度"
                        getAriaValueText={(value) => `${value}%`}
                      />
                    </Col>
                  </Row>
                </Form.Section>
              </div>
            </TabPane>
            <TabPane tab="模板与主题" itemKey="templates">
              <div style={{ paddingTop: 16 }}>
                {externalInvalidRefs.length > 0 && (
                  <Banner
                    type="warning"
                    closeIcon={null}
                    style={{ marginBottom: 16 }}
                    description={
                      <div>
                        主题「{selectedTheme}」下存在 {externalInvalidRefs.length}{' '}
                        处失效模板引用；内置主题会回退默认模板，签名 DSL 主题将明确渲染失败：
                        <ul style={{ margin: '4px 0 0', paddingLeft: 20 }}>
                          {externalInvalidRefs.slice(0, 8).map((ref, i) => (
                            <li key={i}>{describeInvalidRef(ref)}</li>
                          ))}
                          {externalInvalidRefs.length > 8 && <li>等共 {externalInvalidRefs.length} 处…</li>}
                        </ul>
                        请到栏目管理 / 内容编辑中调整对应模板配置。
                      </div>
                    }
                  />
                )}
                <Form.Section text="默认模板（栏目/内容未指定模板时的站点级兜底；留空 = 主题默认）">
                  {renderTemplateDefaults()}
                </Form.Section>
              </div>
            </TabPane>
            <TabPane tab="备案与备注" itemKey="misc">
              <div style={{ paddingTop: 16 }}>
                <Row gutter={16}>
                  <Col span={12}>
                    <Form.Input field="icp" label="ICP 备案号" />
                  </Col>
                  <Col span={12}>
                    <Form.Input field="copyright" label="版权信息" />
                  </Col>
                </Row>
                <Form.Input field="remark" label="备注" />
              </div>
            </TabPane>
          </Tabs>
        </Form>
      </SideSheet>
      <CmsWorkbenchPreview
        visible={previewSiteId !== undefined}
        onClose={() => setPreviewSiteId(undefined)}
        siteId={previewSiteId}
        initialPath="/"
        initialMode="working"
        selection={{ includeSiteConfiguration: true }}
      />
    </>
  );
}
