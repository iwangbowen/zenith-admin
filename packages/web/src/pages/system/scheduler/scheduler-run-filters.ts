export interface RunSearchParams {
  taskName?: string;
  taskType?: string;
  triggerType?: string;
  status?: string;
  alertStatus?: string;
  timeRange: [Date, Date] | null;
}

export const defaultRunSearch: RunSearchParams = {
  taskName: undefined,
  taskType: undefined,
  triggerType: undefined,
  status: undefined,
  alertStatus: undefined,
  timeRange: null,
};
