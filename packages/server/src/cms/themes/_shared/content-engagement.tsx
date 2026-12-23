import type { CmsCommentFormConfig, CmsCommentItem, CmsDetailContext } from '../types';
import { CaptchaBox, FrontFormField, PageLinks } from '../_shared';

/** 正文多页分页导航（单页时不渲染） */
export function BodyPagination({ p }: { p: CmsDetailContext['content']['bodyPagination'] }) {
  return <PageLinks p={p} container="nav" className="body-pagination" />;
}

/**
 * 会员互动条（点赞/收藏）：交互由 islands/likes.ts 按 data-island 挂载（契约：data-content-id 与子元素 id）。
 * 已登录 fetch 会员 API 并上报浏览历史；未登录点击跳会员端登录。静态页可用。
 */
export function InteractionBar({ content }: { content: CmsDetailContext['content'] }) {
  return (
    <div className="interaction-bar" id="interaction-bar" data-island="likes" data-content-id={content.id}>
      <button type="button" id="btn-like" aria-label="点赞">
        赞 <span id="like-count">{content.likeCount}</span>
      </button>
      <button type="button" id="btn-fav" aria-label="收藏">
        收藏 <span id="fav-count">{content.favoriteCount}</span>
      </button>
      <span className="interaction-hint">登录会员后可点赞收藏，同步至会员中心</span>
    </div>
  );
}

/** 评论区：树形两级（顶级+回复）+ 点赞/回复 + 原生 form POST 提交（含蜜罐字段）；登录会员自动切会员通道 */
export function CommentsBlock({ comments, form }: { comments: CmsCommentItem[]; form: CmsCommentFormConfig }) {
  const topLevel = comments.filter((cm) => cm.parentId === 0);
  const repliesOf = (id: number) => comments.filter((cm) => cm.parentId === id);
  const likeAction = (id: number) => `/api/public/cms/comments/${id}/like`;
  const renderItem = (cm: CmsCommentItem, isReply: boolean) => (
    <div
      className={isReply ? 'comment-item comment-reply' : 'comment-item'}
      key={cm.id}
      style={isReply ? { marginLeft: 24 } : undefined}
    >
      <div className="meta">
        <b>{cm.nickname}</b>
        {cm.isMember ? <span className="member-badge">会员</span> : null}
        <time>{cm.createdAt}</time>
      </div>
      <p>{cm.content}</p>
      <div className="comment-actions">
        <form method="post" action={likeAction(cm.id)} style={{ display: 'inline' }}>
          <input type="hidden" name="returnUrl" value={form.returnUrl} />
          <button type="submit" className="comment-like">
            赞 {cm.likeCount > 0 ? `(${cm.likeCount})` : ''}
          </button>
        </form>
        {!isReply ? (
          <button type="button" className="comment-reply-btn" data-comment-id={cm.id} data-nickname={cm.nickname}>
            回复
          </button>
        ) : null}
      </div>
      {!isReply ? repliesOf(cm.id).map((r) => renderItem(r, true)) : null}
    </div>
  );
  return (
    <section className="comments" data-island="comments">
      <h2>评论（{comments.length}）</h2>
      {topLevel.map((cm) => renderItem(cm, false))}
      <form
        className="front-form"
        id="comment-form"
        method="post"
        action={form.action}
        data-member-api={form.memberSubmitApi}
      >
        <input type="hidden" name="contentId" value={form.contentId} />
        <input type="hidden" name="returnUrl" value={form.returnUrl} />
        <input type="hidden" name="parentId" id="comment-parent-id" value="0" />
        <input className="hp" type="text" name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" />
        <div id="reply-hint" style={{ display: 'none', fontSize: 13, color: '#59636e' }}>
          回复给：
          <span id="reply-target" />{' '}
          <button type="button" id="cancel-reply">
            取消回复
          </button>
        </div>
        <FrontFormField label="昵称" id="comment-nick-row" required>
          <input type="text" name="nickname" required maxLength={50} />
        </FrontFormField>
        <FrontFormField label="评论内容" required>
          <textarea name="content" required maxLength={1000} />
        </FrontFormField>
        {form.captchaEnabled ? <CaptchaBox provider="math" /> : null}
        <button type="submit">提交评论（审核后显示）</button>
      </form>
    </section>
  );
}
