import { relations } from 'drizzle-orm';
import { monitorAlertEvents, monitorAlertRules } from '../monitor';

export const monitorAlertRulesRelations = relations(monitorAlertRules, ({ many }) => ({
  events: many(monitorAlertEvents),
}));

export const monitorAlertEventsRelations = relations(monitorAlertEvents, ({ one }) => ({
  rule: one(monitorAlertRules, { fields: [monitorAlertEvents.ruleId], references: [monitorAlertRules.id] }),
}));
