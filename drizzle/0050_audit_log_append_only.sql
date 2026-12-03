-- The audit log is append-only (SAG-203, ADR-076): no row is changed or deleted. The one exception
-- is the foreign key of actor_id, which sets it to NULL when the account row it names is deleted,
-- so the row keeps what was done without who. That update comes from the key's own trigger, one
-- level deeper than a statement (pg_trigger_depth() is 2 there, 1 for an UPDATE written by hand),
-- only once the account row is gone, and it may change nothing else: the whole row is compared, so
-- a column added later is covered too. TRUNCATE is not stopped: the tests and the reset of staging
-- empty the table with it. A role that owns the table can still drop this trigger; it stops a bug,
-- a bad migration or a mistake, not that role.
CREATE FUNCTION audit_log_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND pg_trigger_depth() > 1
     AND OLD.actor_id IS NOT NULL
     AND NEW.actor_id IS NULL
     AND NOT EXISTS (SELECT 1 FROM users WHERE id = OLD.actor_id)
     AND to_jsonb(NEW) - 'actor_id' = to_jsonb(OLD) - 'actor_id'
  THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'audit_log is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
CREATE TRIGGER audit_log_append_only
BEFORE UPDATE OR DELETE ON audit_log
FOR EACH ROW EXECUTE FUNCTION audit_log_append_only();
