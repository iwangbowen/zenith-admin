import { relations } from 'drizzle-orm';
import { tenants } from '../core';
import { managedFiles } from '../files';
import {
  iotAlarmRules,
  iotAlarms,
  iotCommands,
  iotDeviceEvents,
  iotDeviceGroupMembers,
  iotDeviceGroups,
  iotDevices,
  iotDeviceState,
  iotProductEvents,
  iotProductProperties,
  iotProducts,
  iotProductServices,
  iotTelemetry,
  iotFirmwares,
  iotOtaTaskDevices,
  iotOtaTasks,
  iotTelemetryHourly,
  iotAutomationRuns,
  iotAutomations,
  iotForwardRules,
  iotForwardLogs,
  iotDeviceLogs,
  iotMaintenanceWindows,
  iotSchedules,
  iotScheduleRuns,
  iotDeviceWhitelist,
} from '../iot';

export const iotProductsRelations = relations(iotProducts, ({ many, one }) => ({
  tenant: one(tenants, { fields: [iotProducts.tenantId], references: [tenants.id] }),
  properties: many(iotProductProperties),
  services: many(iotProductServices),
  events: many(iotProductEvents),
  devices: many(iotDevices),
  alarmRules: many(iotAlarmRules),
}));

export const iotProductPropertiesRelations = relations(iotProductProperties, ({ one }) => ({
  product: one(iotProducts, { fields: [iotProductProperties.productId], references: [iotProducts.id] }),
}));

export const iotProductServicesRelations = relations(iotProductServices, ({ one }) => ({
  product: one(iotProducts, { fields: [iotProductServices.productId], references: [iotProducts.id] }),
}));

export const iotProductEventsRelations = relations(iotProductEvents, ({ one }) => ({
  product: one(iotProducts, { fields: [iotProductEvents.productId], references: [iotProducts.id] }),
}));

export const iotDevicesRelations = relations(iotDevices, ({ one, many }) => ({
  product: one(iotProducts, { fields: [iotDevices.productId], references: [iotProducts.id] }),
  tenant: one(tenants, { fields: [iotDevices.tenantId], references: [tenants.id] }),
  state: one(iotDeviceState, { fields: [iotDevices.id], references: [iotDeviceState.deviceId] }),
  events: many(iotDeviceEvents),
  telemetry: many(iotTelemetry),
  commands: many(iotCommands),
  alarms: many(iotAlarms),
  groupMembers: many(iotDeviceGroupMembers),
}));

export const iotDeviceStateRelations = relations(iotDeviceState, ({ one }) => ({
  device: one(iotDevices, { fields: [iotDeviceState.deviceId], references: [iotDevices.id] }),
}));

export const iotDeviceEventsRelations = relations(iotDeviceEvents, ({ one }) => ({
  device: one(iotDevices, { fields: [iotDeviceEvents.deviceId], references: [iotDevices.id] }),
}));

export const iotTelemetryRelations = relations(iotTelemetry, ({ one }) => ({
  device: one(iotDevices, { fields: [iotTelemetry.deviceId], references: [iotDevices.id] }),
}));

export const iotCommandsRelations = relations(iotCommands, ({ one }) => ({
  device: one(iotDevices, { fields: [iotCommands.deviceId], references: [iotDevices.id] }),
}));

export const iotAlarmRulesRelations = relations(iotAlarmRules, ({ one, many }) => ({
  product: one(iotProducts, { fields: [iotAlarmRules.productId], references: [iotProducts.id] }),
  device: one(iotDevices, { fields: [iotAlarmRules.deviceId], references: [iotDevices.id] }),
  tenant: one(tenants, { fields: [iotAlarmRules.tenantId], references: [tenants.id] }),
  alarms: many(iotAlarms),
}));

export const iotAlarmsRelations = relations(iotAlarms, ({ one }) => ({
  rule: one(iotAlarmRules, { fields: [iotAlarms.ruleId], references: [iotAlarmRules.id] }),
  device: one(iotDevices, { fields: [iotAlarms.deviceId], references: [iotDevices.id] }),
}));

export const iotDeviceGroupsRelations = relations(iotDeviceGroups, ({ one, many }) => ({
  tenant: one(tenants, { fields: [iotDeviceGroups.tenantId], references: [tenants.id] }),
  members: many(iotDeviceGroupMembers),
}));

export const iotDeviceGroupMembersRelations = relations(iotDeviceGroupMembers, ({ one }) => ({
  group: one(iotDeviceGroups, { fields: [iotDeviceGroupMembers.groupId], references: [iotDeviceGroups.id] }),
  device: one(iotDevices, { fields: [iotDeviceGroupMembers.deviceId], references: [iotDevices.id] }),
}));

export const iotTelemetryHourlyRelations = relations(iotTelemetryHourly, ({ one }) => ({
  device: one(iotDevices, { fields: [iotTelemetryHourly.deviceId], references: [iotDevices.id] }),
}));

export const iotFirmwaresRelations = relations(iotFirmwares, ({ one, many }) => ({
  product: one(iotProducts, { fields: [iotFirmwares.productId], references: [iotProducts.id] }),
  file: one(managedFiles, { fields: [iotFirmwares.fileId], references: [managedFiles.id] }),
  tenant: one(tenants, { fields: [iotFirmwares.tenantId], references: [tenants.id] }),
  otaTasks: many(iotOtaTasks),
}));

export const iotOtaTasksRelations = relations(iotOtaTasks, ({ one, many }) => ({
  firmware: one(iotFirmwares, { fields: [iotOtaTasks.firmwareId], references: [iotFirmwares.id] }),
  product: one(iotProducts, { fields: [iotOtaTasks.productId], references: [iotProducts.id] }),
  tenant: one(tenants, { fields: [iotOtaTasks.tenantId], references: [tenants.id] }),
  devices: many(iotOtaTaskDevices),
}));

export const iotOtaTaskDevicesRelations = relations(iotOtaTaskDevices, ({ one }) => ({
  task: one(iotOtaTasks, { fields: [iotOtaTaskDevices.taskId], references: [iotOtaTasks.id] }),
  device: one(iotDevices, { fields: [iotOtaTaskDevices.deviceId], references: [iotDevices.id] }),
}));

export const iotAutomationsRelations = relations(iotAutomations, ({ one, many }) => ({
  product: one(iotProducts, { fields: [iotAutomations.productId], references: [iotProducts.id] }),
  device: one(iotDevices, { fields: [iotAutomations.deviceId], references: [iotDevices.id] }),
  tenant: one(tenants, { fields: [iotAutomations.tenantId], references: [tenants.id] }),
  runs: many(iotAutomationRuns),
}));

export const iotAutomationRunsRelations = relations(iotAutomationRuns, ({ one }) => ({
  automation: one(iotAutomations, { fields: [iotAutomationRuns.automationId], references: [iotAutomations.id] }),
  device: one(iotDevices, { fields: [iotAutomationRuns.deviceId], references: [iotDevices.id] }),
}));

export const iotForwardRulesRelations = relations(iotForwardRules, ({ one, many }) => ({
  product: one(iotProducts, { fields: [iotForwardRules.productId], references: [iotProducts.id] }),
  group: one(iotDeviceGroups, { fields: [iotForwardRules.groupId], references: [iotDeviceGroups.id] }),
  tenant: one(tenants, { fields: [iotForwardRules.tenantId], references: [tenants.id] }),
  logs: many(iotForwardLogs),
}));

export const iotForwardLogsRelations = relations(iotForwardLogs, ({ one }) => ({
  rule: one(iotForwardRules, { fields: [iotForwardLogs.ruleId], references: [iotForwardRules.id] }),
}));

export const iotDeviceLogsRelations = relations(iotDeviceLogs, ({ one }) => ({
  device: one(iotDevices, { fields: [iotDeviceLogs.deviceId], references: [iotDevices.id] }),
}));

export const iotMaintenanceWindowsRelations = relations(iotMaintenanceWindows, ({ one }) => ({
  product: one(iotProducts, { fields: [iotMaintenanceWindows.productId], references: [iotProducts.id] }),
  group: one(iotDeviceGroups, { fields: [iotMaintenanceWindows.groupId], references: [iotDeviceGroups.id] }),
  device: one(iotDevices, { fields: [iotMaintenanceWindows.deviceId], references: [iotDevices.id] }),
  tenant: one(tenants, { fields: [iotMaintenanceWindows.tenantId], references: [tenants.id] }),
}));

export const iotSchedulesRelations = relations(iotSchedules, ({ one, many }) => ({
  product: one(iotProducts, { fields: [iotSchedules.productId], references: [iotProducts.id] }),
  group: one(iotDeviceGroups, { fields: [iotSchedules.groupId], references: [iotDeviceGroups.id] }),
  device: one(iotDevices, { fields: [iotSchedules.deviceId], references: [iotDevices.id] }),
  tenant: one(tenants, { fields: [iotSchedules.tenantId], references: [tenants.id] }),
  runs: many(iotScheduleRuns),
}));

export const iotScheduleRunsRelations = relations(iotScheduleRuns, ({ one }) => ({
  schedule: one(iotSchedules, { fields: [iotScheduleRuns.scheduleId], references: [iotSchedules.id] }),
}));

export const iotDeviceWhitelistRelations = relations(iotDeviceWhitelist, ({ one }) => ({
  product: one(iotProducts, { fields: [iotDeviceWhitelist.productId], references: [iotProducts.id] }),
  device: one(iotDevices, { fields: [iotDeviceWhitelist.deviceId], references: [iotDevices.id] }),
  tenant: one(tenants, { fields: [iotDeviceWhitelist.tenantId], references: [tenants.id] }),
}));
