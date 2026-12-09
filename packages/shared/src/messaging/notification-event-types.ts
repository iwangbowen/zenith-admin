/**
 * 通知事件目录（Notification Event Catalog）。
 *
 * 事件的**唯一定义源是这份代码**，数据库只存管理员改过的稀疏覆盖行。
 * 这样做的直接收益：
 * - `notify('wiki.doc.commentd', …)` 这类事件 key 拼写错误在编译期就暴露；
 * - 事件变量缺传、类型不符同样编译不过，不会等到线上渲染出 `{{docTitle}}` 字面量；
 * - 业务里删掉调用点后事件目录不会残留幽灵条目（DB 驱动的目录必然与代码脱节）。
 *
 * 新增事件 = 在 `NOTIFICATION_EVENTS` 里加一项 + 在业务处调用 `notify()`，无需迁移、无需种子。
 */
import type {
  InAppMessageType,
  NotificationChannel,
  NotificationEventGroup,
  NotificationRecipientType,
  NotificationSeverity,
} from './constants';

export interface NotificationEventDef {
  /** 所属分组，决定偏好矩阵中的折叠位置 */
  group: NotificationEventGroup;
  /** 事件中文名，展示在偏好矩阵与策略中心 */
  label: string;
  /** 补充说明，展示为矩阵行的次级文案 */
  description?: string;
  severity: NotificationSeverity;
  /**
   * 站内信标签语义。与 `severity` 正交：severity 决定投递策略（如穿透免打扰），
   * inAppType 表达业务状态或系统提示，审批驳回使用 rejected，不视为系统 error。
   * 省略时 critical 为 `error`，其余为 `info`。
   */
  inAppType?: InAppMessageType;
  /** 收件人未做任何配置时实际生效的渠道 */
  defaultChannels: readonly NotificationChannel[];
  /**
   * 允许收件人自行开关的渠道全集。
   * 省略时等于 `defaultChannels`——未列出的渠道不会出现在矩阵里，也无法被偏好打开，
   * 避免用户给「短信」打上勾却因为该事件根本没有短信模板而永远收不到。
   */
  availableChannels?: readonly NotificationChannel[];
  /** 可为该事件配置个人偏好的收件人类型，省略时对用户和会员开放。 */
  preferenceRecipientTypes?: readonly PersonalNotificationRecipientType[];
  /** 强制事件：收件人不可关闭（仅限账号安全等必达场景），矩阵中显示为锁定 */
  mandatory?: boolean;
  /** 穿透免打扰时段直接投递 */
  bypassQuietHours?: boolean;
  /** 各渠道模板 code；未配置的渠道回退到事件自带的标题/正文渲染 */
  templates?: Partial<Record<NotificationChannel, string>>;
  /**
   * 频控：同一收件人在窗口内同事件同渠道最多收到 limit 条，超出记 `rate_limited`。
   * 只给评论/提及这类可能风暴化的事件配置；告警类必达事件不要配。
   */
  rateLimit?: { limit: number; windowMinutes: number; memberOnly?: boolean; acrossChannels?: boolean };
  /** 不在偏好矩阵中展示（如摘要这类由派发层自身触发的元事件） */
  hidden?: boolean;
  /**
   * 变量类型占位。运行期恒为空对象，只用于在编译期把事件 key 与
   * `notify()` 的 `vars` 参数绑定起来。
   */
  vars: Record<string, unknown>;
  /** 默认标题模板，支持 `{{var}}` 占位 */
  title: string;
  /** 默认正文模板，支持 `{{var}}` 占位 */
  content: string;
}

export type PersonalNotificationRecipientType = Exclude<NotificationRecipientType, 'external'>;

/**
 * 保留字面量类型的注册函数。
 * `const` 类型参数让每个事件的 `vars` 保持精确形状，而不是被拓宽成 `Record<string, unknown>`。
 */
export function defineNotificationEvents<const T extends Record<string, NotificationEventDef>>(defs: T): T {
  return defs;
}

/** 变量占位构造器：`vars: eventVars<{ docId: number }>()` 比 `{} as { docId: number }` 更难写错。 */
export function eventVars<V extends Record<string, unknown>>(): V {
  return {} as V;
}
