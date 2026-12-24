import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { usePageLocation } from '@/lib/page-route-context';
import { useRouterLeaveGuard, withoutNavigationGuards } from '@/lib/router-leave-guard';
import { Button, Modal } from '@douyinfe/semi-ui';
import { useDebouncer } from '@tanstack/react-pacer';
import { useAuth } from '@/hooks/useAuth';
import { ModalFooter } from '@/components/ModalFooter';
import type { CmsAlbumImage, CmsContentAttachment } from '@zenith/shared/cms';

export interface CmsEditorDraft {
  values: Record<string, unknown>;
  body: string;
  albumImages: CmsAlbumImage[];
  attachments: CmsContentAttachment[];
  version?: number;
  refreshResourceIds?: number[];
  savedAt: number;
}

/** 编辑页离开确认与恢复副本：借助 TanStack Router blocker 在离开前保存恢复副本。 */
export function useCmsEditorRecovery({
  key,
  dirty,
  getDraft,
}: Readonly<{
  key: string;
  dirty: RefObject<boolean>;
  getDraft: () => Omit<CmsEditorDraft, 'savedAt'>;
}>) {
  const { user } = useAuth();
  const location = usePageLocation();
  const storageKey = `cms-editor-recovery:${user?.id ?? 0}:${key}`;
  const getter = useRef(getDraft);
  getter.current = getDraft;
  const allowed = useRef(false);
  const retiredKeys = useRef(new Set<string>());
  const promotedKey = useRef<string | null>(null);
  const [pending, setPending] = useState<CmsEditorDraft | null>(null);
  const [storageError, setStorageError] = useState(false);
  const persist = useCallback(() => {
    if (retiredKeys.current.has(storageKey)) return true;
    if (!dirty.current) return true;
    try {
      localStorage.setItem(storageKey, JSON.stringify({ ...getter.current(), savedAt: Date.now() }));
      setStorageError(false);
      return true;
    } catch {
      setStorageError(true);
      return false;
    }
  }, [dirty, storageKey]);
  const persistDebouncer = useDebouncer(persist, { wait: 300 });
  const checkpoint = useCallback(() => persistDebouncer.maybeExecute(), [persistDebouncer]);
  const clear = useCallback(() => {
    persistDebouncer.cancel();
    try {
      localStorage.removeItem(storageKey);
    } catch {
      /* 无存储环境仍有离开提醒 */
    }
    setPending(null);
  }, [persistDebouncer, storageKey]);
  /** 用户明确选择「直接离开」：丢弃刚写入的恢复副本，并标记失效，避免卸载时的 persist 把它写回。 */
  const discard = useCallback(() => {
    retiredKeys.current.add(storageKey);
    clear();
  }, [clear, storageKey]);
  useEffect(() => {
    // The editor itself moved the current local draft after its first POST.
    // Keep that recovery copy without offering to restore over the live input.
    if (promotedKey.current === storageKey) {
      promotedKey.current = null;
      setPending(null);
      return;
    }
    try {
      const raw = localStorage.getItem(storageKey);
      const parsed = raw ? (JSON.parse(raw) as CmsEditorDraft) : null;
      if (
        parsed &&
        typeof parsed.savedAt === 'number' &&
        parsed.values &&
        typeof parsed.body === 'string' &&
        Date.now() - parsed.savedAt < 7 * 86400_000
      )
        setPending(parsed);
      else {
        localStorage.removeItem(storageKey);
        setPending(null);
      }
    } catch {
      setPending(null);
    }
  }, [storageKey]);

  const staysInDraft = useCallback(
    (
      current: { pathname: string; search: Record<string, string> },
      next: { pathname: string; search: Record<string, string> },
    ) => {
      if (next.pathname !== current.pathname) return false;
      const before = current.search;
      const after = next.search;
      if (before.id !== after.id) return false;
      return (
        before.id !== undefined || ['siteId', 'channelId', 'contentType'].every((name) => before[name] === after[name])
      );
    },
    [],
  );

  const confirmRef = useRef<() => Promise<boolean>>(async () => false);
  const confirmingRef = useRef(false);
  const skipCleanupPersist = useRef(false);
  confirmRef.current = () =>
    new Promise<boolean>((resolve) => {
      if (confirmingRef.current) {
        resolve(true);
        return;
      }
      confirmingRef.current = true;
      const retained = persist();
      let modal: { destroy: () => void } | null = null;
      const leave = (discardDraft?: boolean) => {
        confirmingRef.current = false;
        if (discardDraft) discard();
        else skipCleanupPersist.current = true;
        modal?.destroy();
        resolve(false);
      };
      const stay = () => {
        confirmingRef.current = false;
        modal?.destroy();
        resolve(true);
      };
      // 自定义 footer 不走 Modal.confirm 自带的确定 / 取消，必须用实例的 destroy 关闭弹窗。
      modal = Modal.confirm({
        title: '离开当前稿件？',
        content: retained
          ? '还有未保存到服务器的修改。可以继续编辑并保存；保留副本后可从本浏览器的恢复副本找回。'
          : '恢复副本保存失败。请返回编辑页保存到服务器，否则离开将丢失当前修改。',
        // ESC / 遮罩 / 关闭图标经这里收尾：漏掉会把确认态留在已关闭的弹窗上，之后离开只剩恢复副本、再也不提示。
        onCancel: () => {
          confirmingRef.current = false;
          resolve(true);
        },
        footer: (
          <ModalFooter
            cancelText="继续编辑"
            onCancel={stay}
            okText={retained ? '保留副本并离开' : '放弃修改并离开'}
            okType={retained ? 'primary' : 'danger'}
            onOk={() => leave()}
            extraActions={
              retained ? (
                <Button type="danger" theme="light" onClick={() => leave(true)}>
                  直接离开
                </Button>
              ) : undefined
            }
          />
        ),
      });
    });

  useRouterLeaveGuard({
    pathname: location.pathname,
    shouldBlock: (current, next) => {
      if (allowed.current || !dirty.current) return false;
      return !staysInDraft(current, next);
    },
    confirmBlock: () => confirmRef.current(),
    shouldWarnBeforeUnload: () => !allowed.current && dirty.current,
  });

  useEffect(() => {
    const pageHide = () => persist();
    window.addEventListener('pagehide', pageHide);
    return () => {
      persistDebouncer.cancel();
      // 确认离开时已把离开前的表单快照写入恢复副本；卸载阶段表单字段已注销，不能再把它覆盖成残缺值。
      if (skipCleanupPersist.current) skipCleanupPersist.current = false;
      else persist();
      window.removeEventListener('pagehide', pageHide);
    };
  }, [persist, persistDebouncer]);

  const navigateSaved = (action: () => void) => {
    allowed.current = true;
    try {
      withoutNavigationGuards(action);
    } finally {
      allowed.current = false;
    }
  };
  const promote = (nextKey: string) => {
    const nextStorageKey = `cms-editor-recovery:${user?.id ?? 0}:${nextKey}`;
    if (nextStorageKey === storageKey) return true;
    persistDebouncer.cancel();
    try {
      if (dirty.current)
        localStorage.setItem(nextStorageKey, JSON.stringify({ ...getter.current(), savedAt: Date.now() }));
      else localStorage.removeItem(nextStorageKey);
      localStorage.removeItem(storageKey);
      // Cleanup of the old route must not recreate a second "new content" draft.
      retiredKeys.current.add(storageKey);
      retiredKeys.current.delete(nextStorageKey);
      promotedKey.current = nextStorageKey;
      setPending(null);
      setStorageError(false);
      return true;
    } catch {
      setStorageError(true);
      return false;
    }
  };
  return { pending, storageError, checkpoint, persist, clear, promote, dismiss: () => setPending(null), navigateSaved };
}
