/** 会员端登录页（静态 CMS 页与会员 SPA 同源） */
export const MEMBER_LOGIN_URL = '/member.html#/';
const MEMBER_AUDIENCE_META = 'meta[name="cms-member-audience"]';

function memberStorageNamespace(): string | null {
  return document.querySelector<HTMLMetaElement>('meta[name="cms-member-storage-namespace"]')?.content || null;
}

/** 读取会员 token；隐私模式等导致 localStorage 不可用时视为未登录 */
export function readMemberToken(): string | null {
  try {
    const namespace = memberStorageNamespace();
    return namespace ? localStorage.getItem(`${namespace}:zenith_member_token`) : null;
  } catch {
    return null;
  }
}

/** 跳转会员端登录（集中一处便于测试替身） */
export function goToMemberLogin(): void {
  location.href = MEMBER_LOGIN_URL;
}

/** 清除本地会员身份（退出 / 会话失效时调用；与会员 SPA 的键约定一致，见 shared/core/constants） */
export function clearMemberTokens(): void {
  try {
    const namespace = memberStorageNamespace();
    if (!namespace) return;
    localStorage.removeItem(`${namespace}:zenith_member_token`);
    localStorage.removeItem(`${namespace}:zenith_member_refresh_token`);
  } catch {
    /* localStorage 不可用时无需清理 */
  }
}

export function isAuthenticatedMemberDocument(doc: Document): boolean {
  return doc.querySelector<HTMLMetaElement>(MEMBER_AUDIENCE_META)?.content === 'authenticated';
}

/** Re-render before mounting the live islands, so they attach to the final document. */
export async function renderMemberDocument(): Promise<void> {
  if (document.querySelector<HTMLMetaElement>(MEMBER_AUDIENCE_META)?.content !== 'guest') return;
  const token = readMemberToken();
  if (!token) return;
  try {
    const response = await fetch(location.href, {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return;
    const html = await response.text();
    if (!isAuthenticatedMemberDocument(new DOMParser().parseFromString(html, 'text/html'))) return;
    document.open();
    document.write(html);
    document.close();
  } catch {
    // Keep the public page usable if the member session cannot be resolved.
  }
}
