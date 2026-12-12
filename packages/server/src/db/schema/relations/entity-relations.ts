import { relations } from 'drizzle-orm';
import { domainEventSubjects, domainEvents, entityRelationEdges } from '../entity-relations';

export const domainEventsRelations = relations(domainEvents, ({ many }) => ({
  subjects: many(domainEventSubjects),
}));

export const domainEventSubjectsRelations = relations(domainEventSubjects, ({ one }) => ({
  event: one(domainEvents, { fields: [domainEventSubjects.eventId], references: [domainEvents.id] }),
}));

// Entity relation edges intentionally have no `one()` relations for source or
// target: those columns are polymorphic references resolved by domain services.
export const entityRelationEdgesRelations = relations(entityRelationEdges, () => ({}));
