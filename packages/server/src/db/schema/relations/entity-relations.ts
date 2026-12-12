import { relations } from 'drizzle-orm';
import { domainEventSubjects, domainEvents, entityRelationEdges } from '../entity-relations';

export const domainEventsRelations = relations(domainEvents, ({ many }) => ({
  subjects: many(domainEventSubjects),
}));

export const domainEventSubjectsRelations = relations(domainEventSubjects, ({ one }) => ({
  event: one(domainEvents, { fields: [domainEventSubjects.eventId], references: [domainEvents.id] }),
}));

export const entityRelationEdgesRelations = relations(entityRelationEdges, () => ({}));
