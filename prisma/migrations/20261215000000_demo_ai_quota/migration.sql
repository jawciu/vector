-- Internal counter, outside the public schema exposed by Supabase.
CREATE SCHEMA IF NOT EXISTS vector_internal;
REVOKE ALL ON SCHEMA vector_internal FROM PUBLIC;
CREATE TABLE vector_internal.ai_daily_requests (
  day date PRIMARY KEY,
  requests integer NOT NULL CHECK (requests > 0)
);
