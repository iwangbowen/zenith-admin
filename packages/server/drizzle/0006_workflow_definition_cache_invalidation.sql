CREATE TRIGGER "workflow_definitions_cache_invalidation"
  AFTER INSERT OR UPDATE OR DELETE ON "workflow_definitions"
  FOR EACH ROW EXECUTE FUNCTION notify_cache_invalidate('id');
