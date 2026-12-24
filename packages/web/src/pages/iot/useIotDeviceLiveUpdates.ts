import { useQueryClient } from '@tanstack/react-query';
import type { IotDeviceShadow } from '@zenith/shared/iot';
import { iotDeviceEventKeys, iotShadowKeys, iotTelemetryKeys } from '@/hooks/queries/iot-devices';
import { useWebSocket } from '@/hooks/useWebSocket';

/** 实时通道：遥测/影子帧直接合并进缓存（免轮询），事件帧精确失效事件列表 */
export function useIotDeviceLiveUpdates(deviceId: number | null) {
  const qc = useQueryClient();
  useWebSocket((msg) => {
    if (!deviceId) return;
    if (msg.type === 'iot:shadow' && msg.payload.deviceId === deviceId) {
      const { reported, desired, desiredVersion } = msg.payload;
      qc.setQueryData<IotDeviceShadow>(iotShadowKeys.of(deviceId), (prev) =>
        prev ? { ...prev, reported, desired, desiredVersion } : prev,
      );
    } else if (msg.type === 'iot:telemetry' && msg.payload.deviceId === deviceId) {
      const { metrics, reportedAt } = msg.payload;
      qc.setQueryData<IotDeviceShadow>(iotShadowKeys.of(deviceId), (prev) =>
        prev ? { ...prev, reported: { ...prev.reported, ...metrics }, reportedAt, online: true } : prev,
      );
      void qc.invalidateQueries({ queryKey: iotTelemetryKeys.all });
    } else if (msg.type === 'iot:device-event' && msg.payload.deviceId === deviceId) {
      void qc.invalidateQueries({ queryKey: iotDeviceEventKeys.all });
    }
  });
}
