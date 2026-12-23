import { useCallback, useEffect, useRef, useState } from 'react';
import { useDebouncer } from '@tanstack/react-pacer';
import { useNavigate, useRouter } from '@tanstack/react-router';
import { usePageLocation } from '@/lib/page-route-context';
import { useRouterLeaveGuard } from '@/lib/router-leave-guard';
import { optionalStringField, usePageSearch } from '@/lib/page-search';
import { Banner, Button, Checkbox, Input, Modal, Select, Space, TextArea, Toast, Typography } from '@douyinfe/semi-ui';
import { ArrowLeft, Eye, EyeOff, HardDrive, Save, Send } from 'lucide-react';
import type { WikiDoc } from '@zenith/shared/wiki';
import MarkdownPreviewPanel from '@/components/MarkdownPreviewPanel';
import PageLoading from '@/components/PageLoading';
import FileAttachment, { type AttachmentItem } from '@/components/FileAttachment';
import { DriveNodePicker } from '@/pages/drive/components/DriveNodePicker';
import { ApiError } from '@/lib/query';
import './WikiDocEditPage.css';
import { useAllWikiTags } from '@/hooks/queries/wiki-tags';
import { useAllWikiTemplates } from '@/hooks/queries/wiki-templates';
import { useCreateWikiDoc, useSubmitWikiDoc, useUpdateWikiDoc, useWikiDocDetail } from '@/hooks/queries/wiki-docs';
import { useMyWikiSpaces } from '@/hooks/queries/wiki-spaces';
import { usePermission } from '@/hooks/usePermission';
import { useAuth } from '@/hooks/useAuth';

const { Text } = Typography;

interface EditorDraft {
  title: string;
  summary: string;
  content: string;
  tagIds: number[];
  requireReadReceipt?: boolean;
  changeNote?: string;
  attachments?: AttachmentItem[];
  savedAt: string;
}

/**
 * 全屏 Markdown 编辑器（搭建器型工作区，保存后不关闭）：
 * 不适用 useEditModal —— 非弹窗表单、双栏实时预览、保存后需原地继续编辑。
 */
const wikiDocEditSearch = {
  id: optionalStringField(),
  spaceId: optionalStringField(),
  parentId: optionalStringField(),
};

export default function WikiDocEditPage() {
  const navigate = useNavigate();
  const router = useRouter();
  const location = usePageLocation();
  const pageSearch = usePageSearch(wikiDocEditSearch);
  const { hasPermission } = usePermission();
  const { user } = useAuth();
  const { id: idRaw, spaceId: spaceIdRaw, parentId: parentIdRaw } = pageSearch.values;
  const id = idRaw ? Number(idRaw) : undefined;
  const spaceIdParam = spaceIdRaw ? Number(spaceIdRaw) : undefined;
  const parentIdParam = parentIdRaw ? Number(parentIdRaw) : undefined;
  const invalidParam = [idRaw, spaceIdRaw, parentIdRaw].some(
    (raw) => raw !== undefined && (!Number.isInteger(Number(raw)) || Number(raw) <= 0),
  );

  const detailQuery = useWikiDocDetail(invalidParam ? undefined : id);
  const createMutation = useCreateWikiDoc();
  const updateMutation = useUpdateWikiDoc();
  const submitMutation = useSubmitWikiDoc();
  const tagsQuery = useAllWikiTags();
  const templatesQuery = useAllWikiTemplates();
  const mySpacesQuery = useMyWikiSpaces();
  const saving = createMutation.isPending || updateMutation.isPending;

  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [content, setContent] = useState('');
  const [tagIds, setTagIds] = useState<number[]>([]);
  const [attachments, setAttachments] = useState<AttachmentItem[]>([]);
  const [requireReadReceipt, setRequireReadReceipt] = useState(false);
  const [changeNote, setChangeNote] = useState('');
  const [showPreview, setShowPreview] = useState(true);
  const [drivePickerVisible, setDrivePickerVisible] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [pendingDraft, setPendingDraft] = useState<EditorDraft | null>(null);
  const seededDocId = useRef<number | null>(null);
  // 离开确认弹窗（页内受控：与页面同树挂载/卸载，避免 Modal.confirm 独立 root 在 afterClose 卸载时撞上渲染帧）
  const [leaveConfirmVisible, setLeaveConfirmVisible] = useState(false);
  // 乐观锁：保存时回传加载详情时的 revision，冲突时服务端返回 409
  const revisionRef = useRef<number | undefined>(undefined);
  // 保存请求进行中继续打字的检测（闭包快照与现值比对）
  const titleRef = useRef('');
  titleRef.current = title;
  const contentRef = useRef('');
  contentRef.current = content;
  const summaryRef = useRef('');
  summaryRef.current = summary;
  const tagIdsRef = useRef<number[]>([]);
  tagIdsRef.current = tagIds;
  const attachmentsRef = useRef<AttachmentItem[]>([]);
  attachmentsRef.current = attachments;
  const receiptRef = useRef(false);
  receiptRef.current = requireReadReceipt;
  const changeNoteRef = useRef('');
  changeNoteRef.current = changeNote;

  // 草稿键含 parentId：同空间「新建子文档」与「新建根文档」草稿互不串扰
  const draftKey = `wiki-doc-draft:${id ?? `new-${spaceIdParam ?? 0}-${parentIdParam ?? 'root'}`}`;

  const readDraft = useCallback((): EditorDraft | null => {
    try {
      const raw = localStorage.getItem(draftKey);
      return raw ? (JSON.parse(raw) as EditorDraft) : null;
    } catch {
      return null;
    }
  }, [draftKey]);

  const clearDraft = useCallback(() => {
    try {
      localStorage.removeItem(draftKey);
    } catch {
      /* storage unavailable */
    }
  }, [draftKey]);

  // 编辑模式：详情到达后播种一次表单；新建模式立即检测本地草稿
  useEffect(() => {
    if (!id) {
      setPendingDraft(readDraft());
      return;
    }
    const doc = detailQuery.data;
    if (!doc || seededDocId.current === doc.id) return;
    seededDocId.current = doc.id;
    revisionRef.current = doc.revision;
    setTitle(doc.title);
    setSummary(doc.summary ?? '');
    setContent(doc.content ?? '');
    setTagIds(doc.tagIds);
    setAttachments(doc.attachments ?? []);
    setRequireReadReceipt(doc.requireReadReceipt);
    setDirty(false);
    setPendingDraft(readDraft());
  }, [id, detailQuery.data, readDraft]);

  // 自动保存草稿：有未保存修改时每 2 秒落一次 localStorage，异常退出可恢复
  const draftDebouncer = useDebouncer(
    () => {
      try {
        const draft: EditorDraft = {
          title,
          summary,
          content,
          tagIds,
          requireReadReceipt,
          changeNote,
          attachments,
          savedAt: new Date().toLocaleString('sv-SE').replace('T', ' ').slice(0, 19),
        };
        localStorage.setItem(draftKey, JSON.stringify(draft));
      } catch {
        /* storage unavailable */
      }
    },
    { wait: 2000 },
  );

  useEffect(() => {
    if (!dirty) {
      draftDebouncer.cancel();
      return;
    }
    draftDebouncer.maybeExecute();
  }, [dirty, title, summary, content, tagIds, requireReadReceipt, changeNote, attachments, draftKey, draftDebouncer]);

  function restoreDraft() {
    if (!pendingDraft) return;
    setTitle(pendingDraft.title);
    setSummary(pendingDraft.summary);
    setContent(pendingDraft.content);
    setTagIds(pendingDraft.tagIds);
    setRequireReadReceipt(pendingDraft.requireReadReceipt ?? false);
    setChangeNote(pendingDraft.changeNote ?? '');
    setAttachments(pendingDraft.attachments ?? []);
    setDirty(true);
    setPendingDraft(null);
  }

  function discardDraft() {
    clearDraft();
    setPendingDraft(null);
  }

  const pendingLeaveResolveRef = useRef<((allow: boolean) => void) | null>(null);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const confirmLeaveRef = useRef<() => Promise<boolean>>(async () => false);
  confirmLeaveRef.current = () =>
    new Promise<boolean>((resolve) => {
      pendingLeaveResolveRef.current = resolve;
      setLeaveConfirmVisible(true);
    });
  useRouterLeaveGuard({
    pathname: location.pathname,
    shouldBlock: (current, next) => {
      if (current.pathname === next.pathname) return false;
      return dirtyRef.current;
    },
    confirmBlock: () => confirmLeaveRef.current(),
    shouldWarnBeforeUnload: () => dirtyRef.current,
  });

  const loading = !!id && detailQuery.isPending;
  const doc = detailQuery.data;

  // 页面级门控：与服务端 ensureDocEditable 同口径，不满足只读拦截而非画可写表单等保存才报错
  const gateSpaceId = doc?.spaceId ?? spaceIdParam;
  const gateRole =
    gateSpaceId !== undefined ? (mySpacesQuery.data?.find((s) => s.id === gateSpaceId)?.myRole ?? null) : null;
  const isSpaceAdmin = gateRole === 'owner' || gateRole === 'admin';
  const isEditorPlus = isSpaceAdmin || gateRole === 'editor';
  const canEditExisting =
    !!doc && hasPermission('wiki:doc:edit') && (isSpaceAdmin || (isEditorPlus && doc.createdBy === user?.id));
  const canCreateHere = !id && gateSpaceId !== undefined && hasPermission('wiki:doc:create') && isEditorPlus;
  const readOnlyReason = !id
    ? gateSpaceId !== undefined && mySpacesQuery.data && !canCreateHere
      ? '当前角色无权在该知识空间新建文档'
      : null
    : doc && doc.status === 'pending'
      ? '文档正在审核中，撤回后才能继续编辑'
      : doc && doc.isArchived
        ? '文档已归档，请先在内容治理中取消归档'
        : doc && !canEditExisting && !mySpacesQuery.isPending
          ? '没有编辑该文档的权限（须为作者且空间 editor+，或空间管理员）'
          : null;

  function markDirty() {
    if (!dirty) setDirty(true);
  }

  function applyTemplate(templateId: number) {
    const tpl = templatesQuery.data?.find((t) => t.id === templateId);
    if (!tpl) return;
    if (content.trim()) {
      Toast.warning('已有内容，模板将追加到正文末尾');
      setContent((c) => `${c}\n\n${tpl.content}`);
    } else {
      setContent(tpl.content);
    }
    markDirty();
  }

  /** 409 冲突：他人已保存过，提供刷新或继续编辑的选择 */
  function handleConflict() {
    Modal.confirm({
      title: '文档已被他人修改',
      content: '当前编辑基于旧版本。可加载最新内容（放弃本次修改，本地草稿仍保留），或继续编辑稍后自行处理。',
      okText: '加载最新内容',
      cancelText: '继续编辑',
      onOk: () => {
        seededDocId.current = null;
        setDirty(false);
        void detailQuery.refetch();
      },
    });
  }

  async function handleSave(): Promise<number | null> {
    if (!title.trim()) {
      Toast.warning('请填写文档标题');
      return null;
    }
    const snapshotTitle = title;
    const snapshotContent = content;
    const snapshotRest = JSON.stringify({
      summary,
      tagIds,
      requireReadReceipt,
      changeNote,
      fileIds: attachments.map((a) => a.fileId),
    });
    const fileIds = attachments.map((a) => a.fileId);
    try {
      let saved: WikiDoc;
      if (id) {
        saved = await updateMutation.mutateAsync({
          params: { id },
          body: {
            title: title.trim(),
            summary: summary || null,
            content,
            tagIds,
            fileIds,
            requireReadReceipt,
            changeNote: changeNote || undefined,
            revision: revisionRef.current,
          },
        });
      } else {
        // 缺少空间参数的新建入口在渲染层已拦截
        if (spaceIdParam === undefined) return null;
        saved = await createMutation.mutateAsync({
          body: {
            spaceId: spaceIdParam,
            parentId: parentIdParam ?? null,
            title: title.trim(),
            summary: summary || undefined,
            content,
            tagIds,
            fileIds,
            requireReadReceipt,
          },
        });
      }
      revisionRef.current = saved.revision;
      // 保存期间继续打字：保留 dirty 与在途输入，且先标记已播种防止 navigate 后用服务端版本覆盖新输入
      const editedDuringSave =
        titleRef.current !== snapshotTitle ||
        contentRef.current !== snapshotContent ||
        JSON.stringify({
          summary: summaryRef.current,
          tagIds: tagIdsRef.current,
          requireReadReceipt: receiptRef.current,
          changeNote: changeNoteRef.current,
          fileIds: attachmentsRef.current.map((a) => a.fileId),
        }) !== snapshotRest;
      seededDocId.current = saved.id;
      setDirty(editedDuringSave);
      if (!editedDuringSave) {
        setChangeNote('');
        clearDraft();
      }
      if (!id) void navigate({ href: `/wiki/docs/edit?id=${saved.id}`, replace: true });
      return saved.id;
    } catch (err) {
      if (err instanceof ApiError && err.code === 409) handleConflict();
      return null;
    }
  }

  async function handleSaveOnly() {
    const savedId = await handleSave();
    if (savedId) Toast.success('保存成功');
  }

  async function handleSaveAndSubmit() {
    const savedId = await handleSave();
    if (!savedId) return;
    submitMutation.mutate(
      { params: { id: savedId } },
      {
        onSuccess: (saved) => {
          Toast.success(saved.status === 'published' ? '已发布' : '已提交审核');
          leave();
        },
      },
    );
  }

  /** 离开编辑页：有站内历史可回退，否则显式回到文档中心并带上空间/文档上下文 */
  function leave() {
    // 新标签页的 about:blank 也占一条历史，直接用 >1 会退到白屏；>2 才视为有可回退的站内页
    if (window.history.length > 2) {
      router.history.back();
      return;
    }
    const fallbackSpaceId = doc?.spaceId ?? spaceIdParam;
    const params = new URLSearchParams();
    if (fallbackSpaceId !== undefined) params.set('spaceId', String(fallbackSpaceId));
    if (id !== undefined) params.set('docId', String(id));
    const query = params.toString();
    void navigate({ href: query ? `/wiki/docs?${query}` : '/wiki/docs' });
  }

  function handleBack() {
    if (!dirty) {
      leave();
      return;
    }
    pendingLeaveResolveRef.current = null;
    // 未保存保护：显式确认后才放弃修改（并清除自动草稿），确认前 beforeunload 始终有效
    setLeaveConfirmVisible(true);
  }

  function handleConfirmLeave() {
    setLeaveConfirmVisible(false);
    clearDraft();
    // 同步清脏标记再继续导航，避免再次触发拦截。
    dirtyRef.current = false;
    setDirty(false);
    const resolve = pendingLeaveResolveRef.current;
    pendingLeaveResolveRef.current = null;
    if (resolve) {
      resolve(false);
      return;
    }
    leave();
  }

  function handleCancelLeave() {
    const resolve = pendingLeaveResolveRef.current;
    pendingLeaveResolveRef.current = null;
    resolve?.(true);
    setLeaveConfirmVisible(false);
  }

  if (invalidParam) {
    return (
      <div className="page-container">
        <Banner type="danger" description="链接参数不合法（文档/空间 ID 必须为正整数），请从文档中心重新进入" />
        <Button
          style={{ marginTop: 12 }}
          onClick={() => {
            void navigate({ href: '/wiki/docs' });
          }}
        >
          返回文档中心
        </Button>
      </div>
    );
  }

  if (!id && spaceIdParam === undefined) {
    return (
      <div className="page-container">
        <Banner type="warning" description="缺少空间参数，请从文档中心进入新建" />
      </div>
    );
  }

  if (id && detailQuery.isError) {
    return (
      <div className="page-container">
        <Banner type="danger" description="文档加载失败或没有访问权限，无法进入编辑">
          <Space spacing={8} style={{ marginTop: 8 }}>
            <Button size="small" onClick={() => void detailQuery.refetch()}>
              重试
            </Button>
            <Button
              size="small"
              onClick={() => {
                void navigate({ href: '/wiki/docs' });
              }}
            >
              返回文档中心
            </Button>
          </Space>
        </Banner>
      </div>
    );
  }

  if (!loading && readOnlyReason) {
    return (
      <div className="page-container">
        <Banner type="warning" description={readOnlyReason} />
        <Button style={{ marginTop: 12 }} onClick={leave}>
          返回
        </Button>
      </div>
    );
  }

  return (
    <div
      className="page-container page-container--stretch"
      style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
    >
      {pendingDraft ? (
        <Banner
          type="info"
          description={`检测到 ${pendingDraft.savedAt} 自动保存的草稿，是否恢复？`}
          onClose={() => setPendingDraft(null)}
        >
          <Space spacing={8}>
            <Button size="small" theme="solid" onClick={restoreDraft}>
              恢复草稿
            </Button>
            <Button size="small" onClick={discardDraft}>
              丢弃
            </Button>
          </Space>
        </Banner>
      ) : null}
      {/* 顶栏 */}
      <Modal
        title="放弃未保存的修改？"
        visible={leaveConfirmVisible}
        onCancel={handleCancelLeave}
        onOk={handleConfirmLeave}
        okText="放弃并离开"
        cancelText="继续编辑"
        okButtonProps={{ type: 'danger', theme: 'solid' }}
        closeOnEsc
        maskClosable={false}
      >
        当前有未保存的修改，离开将丢弃这些修改（自动保存的草稿也会一并清除）。
      </Modal>
      <div
        style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}
      >
        <Space spacing={8}>
          <Button icon={<ArrowLeft size={14} />} onClick={handleBack}>
            返回
          </Button>
          {doc ? (
            <Text type="tertiary" size="small">
              当前 v{doc.currentVersion} · {doc.spaceName ?? ''}
            </Text>
          ) : null}
        </Space>
        <Space spacing={8}>
          <Select
            placeholder="选用模板"
            style={{ width: 150 }}
            showClear
            optionList={(templatesQuery.data ?? []).map((t) => ({ value: t.id, label: t.name }))}
            onChange={(v) => {
              if (v !== undefined) applyTemplate(Number(v));
            }}
          />
          <Button
            icon={showPreview ? <EyeOff size={14} /> : <Eye size={14} />}
            onClick={() => setShowPreview((s) => !s)}
          >
            {showPreview ? '隐藏预览' : '显示预览'}
          </Button>
          <Button icon={<HardDrive size={14} />} onClick={() => setDrivePickerVisible(true)}>
            插入网盘文件
          </Button>
          <Button icon={<Save size={14} />} loading={saving} onClick={() => void handleSaveOnly()}>
            保存草稿
          </Button>
          {doc?.status !== 'published' ? (
            <Button
              theme="solid"
              icon={<Send size={14} />}
              loading={saving || submitMutation.isPending}
              onClick={() => void handleSaveAndSubmit()}
            >
              保存并提交发布
            </Button>
          ) : null}
        </Space>
      </div>

      {/* 元信息行：统一宽度（flex 1 1 240px），常驻小标签说明字段语义 */}
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <div style={{ flex: '1 1 240px', minWidth: 200 }}>
          <Text size="small" type="tertiary" style={{ display: 'block', marginBottom: 4 }}>
            文档标题（必填）
          </Text>
          <Input
            style={{ width: '100%' }}
            placeholder="请输入文档标题"
            aria-label="文档标题"
            value={title}
            onChange={(v) => {
              setTitle(v);
              markDirty();
            }}
            maxLength={200}
          />
        </div>
        <div style={{ flex: '1 1 240px', minWidth: 200 }}>
          <Text size="small" type="tertiary" style={{ display: 'block', marginBottom: 4 }}>
            摘要（选填）
          </Text>
          <Input
            style={{ width: '100%' }}
            placeholder="用于列表与搜索展示"
            aria-label="摘要"
            value={summary}
            onChange={(v) => {
              setSummary(v);
              markDirty();
            }}
            maxLength={500}
          />
        </div>
        <div style={{ flex: '1 1 240px', minWidth: 200 }}>
          <Text size="small" type="tertiary" style={{ display: 'block', marginBottom: 4 }}>
            标签
          </Text>
          <Select
            multiple
            style={{ width: '100%' }}
            placeholder="选择标签"
            aria-label="标签"
            value={tagIds}
            onChange={(v) => {
              setTagIds((v as number[]) ?? []);
              markDirty();
            }}
            optionList={(tagsQuery.data ?? []).map((t) => ({ value: t.id, label: t.name }))}
            maxTagCount={4}
            showRestTagsPopover
          />
        </div>
        {id ? (
          <div style={{ flex: '1 1 240px', minWidth: 200 }}>
            <Text size="small" type="tertiary" style={{ display: 'block', marginBottom: 4 }}>
              本次变更说明（选填）
            </Text>
            <Input
              style={{ width: '100%' }}
              placeholder="记入版本历史"
              aria-label="本次变更说明"
              value={changeNote}
              onChange={(v) => {
                setChangeNote(v);
                markDirty();
              }}
              maxLength={300}
            />
          </div>
        ) : null}
        <Checkbox
          checked={requireReadReceipt}
          onChange={(e) => {
            setRequireReadReceipt(!!e.target.checked);
            markDirty();
          }}
        >
          要求阅读确认
        </Checkbox>
      </div>

      {/* 编辑器主体（高度链：page-container--stretch → wiki-editor-body → textarea） */}
      <div className="wiki-editor-body">
        {loading ? (
          <div className="wiki-editor-loading">
            <PageLoading inline />
          </div>
        ) : (
          <>
            <TextArea
              className="wiki-editor-textarea"
              placeholder={'使用 Markdown 编写文档内容...\n\n# 一级标题\n## 二级标题\n- 列表项\n**加粗** `代码`'}
              value={content}
              onChange={(v) => {
                setContent(v);
                markDirty();
              }}
            />
            {showPreview ? (
              <div className="wiki-editor-preview">
                <MarkdownPreviewPanel content={content || '*预览区：左侧输入 Markdown 后此处实时渲染*'} />
              </div>
            ) : null}
          </>
        )}
      </div>

      {/* 附件 */}
      <FileAttachment
        mode="edit"
        title="附件"
        value={attachments}
        onChange={(items) => {
          setAttachments(items);
          markDirty();
        }}
        limit={10}
        maxSizeMB={50}
      />
      <DriveNodePicker
        visible={drivePickerVisible}
        allowFolders
        title="插入网盘文件链接"
        okText="插入链接"
        onCancel={() => setDrivePickerVisible(false)}
        onOk={({ node, url }) => {
          // 只插入站内链接，不复制对象：读者仍按网盘 ACL 判定可见性
          const snippet = `[${node.type === 'folder' ? '📁' : '📎'} ${node.name}](${url})`;
          setContent((current) => (current ? `${current.replace(/\s*$/, '')}\n\n${snippet}\n` : `${snippet}\n`));
          markDirty();
          setDrivePickerVisible(false);
          Toast.success('已插入网盘链接');
        }}
      />
    </div>
  );
}
