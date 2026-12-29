-- Use the staging project only. Generate a random 64-character hex password on
-- your Mac and replace REPLACE_RUNTIME_PASSWORD before running this once.
BEGIN;
DO $setup$
DECLARE p text := 'REPLACE_RUNTIME_PASSWORD';
BEGIN
  IF p !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'Use openssl rand -hex 32'; END IF;
  IF to_regrole('dosely_runtime') IS NOT NULL THEN RAISE EXCEPTION 'Runtime role already exists; stop and inspect'; END IF;
  EXECUTE format('CREATE ROLE dosely_runtime LOGIN NOINHERIT NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD %L',p);
END;
$setup$;
GRANT CONNECT ON DATABASE postgres TO dosely_runtime;
GRANT dosely_backend TO dosely_runtime;
INSERT INTO storage.buckets(id,name,public,file_size_limit)
VALUES('dosely-private-backups','dosely-private-backups',false,16777216);
COMMIT;
