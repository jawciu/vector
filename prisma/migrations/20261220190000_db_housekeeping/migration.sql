-- Bring the Notification table in line with the other public tables, and pin
-- the trigger function's search path. Both statements are idempotent; already
-- applied to the deployed project on 2026-12-20.
ALTER TABLE "Notification" ENABLE ROW LEVEL SECURITY;
ALTER FUNCTION check_task_company_consistency() SET search_path = public, pg_temp;
