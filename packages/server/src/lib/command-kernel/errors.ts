import { COMMAND_ERROR_REASONS, type CommandErrorReason } from './reasons';
import { HTTPException } from 'hono/http-exception';

export type { CommandErrorReason };

/** 命令内核统一错误，带 HTTP 状态、reason 与重试提示。 */
export class CommandKernelError extends Error {
  readonly status: number;
  readonly reason: string;
  readonly retryAfterSeconds?: number;

  constructor(status: number, message: string, reason: string, retryAfterSeconds?: number) {
    super(message);
    this.name = 'CommandKernelError';
    this.status = status;
    this.reason = reason;
    this.retryAfterSeconds = retryAfterSeconds;
  }

  toBody(): { code: number; message: string; data: null; reason: string } {
    return { code: this.status, message: this.message, data: null, reason: this.reason };
  }
}

export class CommandKernelTimeoutError extends CommandKernelError {
  constructor(timeoutMs: number) {
    super(503, `命令执行超过 ${timeoutMs}ms 预算，请稍后重试`, COMMAND_ERROR_REASONS.commandTimeout, 1);
    this.name = 'CommandKernelTimeoutError';
  }
}

export function commandKeyRequiredError(): CommandKernelError {
  return new CommandKernelError(400, '缺少 Idempotency-Key 请求头', COMMAND_ERROR_REASONS.keyRequired);
}

export function commandKeyInvalidError(): CommandKernelError {
  return new CommandKernelError(400, 'Idempotency-Key 必须为 16–128 位 URL 安全字符', COMMAND_ERROR_REASONS.keyInvalid);
}

export function commandConflictError(): CommandKernelError {
  return new CommandKernelError(409, '同一 Idempotency-Key 不能提交不同内容', COMMAND_ERROR_REASONS.keyConflict);
}

export function commandInProgressError(): CommandKernelError {
  return new CommandKernelError(425, '相同请求正在处理中，请稍后重试', COMMAND_ERROR_REASONS.inProgress, 1);
}

export function commandPayloadTooLargeError(label: '输入' | '结果' | '副作用'): CommandKernelError {
  return new CommandKernelError(413, `命令${label}超过载荷大小限制`, COMMAND_ERROR_REASONS.payloadTooLarge);
}

/** 把内核错误转换为 HTTPException 供全局 onError 使用（保留结构化响应由路由包装器处理）。 */
export function toHTTPException(error: CommandKernelError): HTTPException {
  return new HTTPException(error.status as never, { message: error.message });
}
