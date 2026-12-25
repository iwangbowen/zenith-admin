export type EntityStatus = 'enabled' | 'disabled';

export interface ApiResponse<T = unknown> {
  code: number;
  message: string;
  data: T;
  /** Command Kernel 等结构化失败响应附带的机器可读原因 */
  reason?: string;
}

export interface PaginatedResponse<T> {
  list: T[];
  total: number;
  page: number;
  pageSize: number;
}
