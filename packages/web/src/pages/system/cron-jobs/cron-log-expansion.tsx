import { Descriptions, Typography } from '@douyinfe/semi-ui';
import type { CronJobLog } from '@zenith/shared/platform';

export const cronLogExpansion = {
  hideExpandedColumn: true,
  rowExpandable: (log?: CronJobLog) => Boolean(log?.output?.trim() || log?.errorMessage?.trim()),
  expandedRowRender(log?: CronJobLog) {
    if (!log) return null;

    const textStyle = { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } as const;
    return (
      <Descriptions
        size="small"
        data={[
          ...(log.output?.trim()
            ? [{ key: '执行输出', value: <Typography.Text style={textStyle}>{log.output}</Typography.Text> }]
            : []),
          ...(log.errorMessage?.trim()
            ? [
                {
                  key: '失败原因',
                  value: (
                    <Typography.Text type="danger" style={textStyle}>
                      {log.errorMessage}
                    </Typography.Text>
                  ),
                },
              ]
            : []),
          ...(log.attempt > 0 ? [{ key: '重试序号', value: log.attempt }] : []),
        ]}
      />
    );
  },
};
