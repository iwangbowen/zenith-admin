import { Tag, Tooltip } from '@douyinfe/semi-ui';
import type { WorkflowSlaLevel } from '@zenith/shared/workflow';

interface Props {
  level?: WorkflowSlaLevel;
  overdueSec?: number | null;
  deadline?: string | null;
}

/** 秒数 → 人类可读时长（向上取整到分钟/小时/天） */
function humanizeSec(sec: number): string {
  const s = Math.abs(sec);
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} 分钟`;
  if (s < 86400) return `${Math.round(s / 3600)} 小时`;
  return `${Math.round(s / 86400)} 天`;
}

/** 待办 SLA 标签：未配置则不渲染；充裕→绿、临近→橙、已超时→红 */
export default function WorkflowSLATag({ level, overdueSec, deadline }: Props) {
  // 未配置 SLA 时直接不占位，避免与“暂无时限”混淆。
  if (!level || level === 'none' || overdueSec == null) {
    return null;
  }
  const tip = deadline ? `截止 ${deadline}` : undefined;
  let color: 'green' | 'orange' | 'red';
  let text: string;
  if (level === 'overdue') {
    color = 'red';
    text = `已超时 ${humanizeSec(overdueSec)}`;
  } else if (level === 'warning') {
    color = 'orange';
    text = `即将超时（剩 ${humanizeSec(overdueSec)}）`;
  } else {
    color = 'green';
    text = `剩 ${humanizeSec(overdueSec)}`;
  }
  const tag = (
    <Tag size="small" color={color}>
      {text}
    </Tag>
  );
  return tip ? <Tooltip content={tip}>{tag}</Tooltip> : tag;
}
