-- Run only after successful Edge deployment and a manual authenticated job test.
-- In Supabase enable pg_cron (Cron integration) and pg_net first.
-- Replace both placeholders. The job secret MUST equal DOSELY_JOB_SECRET.
BEGIN;
DO $setup$
DECLARE
  project_url text := 'REPLACE_PROJECT_URL';
  job_secret text := 'REPLACE_JOB_SECRET';
BEGIN
  IF project_url !~ '^https://[a-z0-9]+\.supabase\.co$' OR job_secret !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'Set the project URL and 64-character job secret'; END IF;
  IF EXISTS(SELECT 1 FROM vault.decrypted_secrets WHERE name IN ('dosely_job_secret','dosely_project_url')) THEN RAISE EXCEPTION 'Vault configuration already exists; inspect before rerunning'; END IF;
  PERFORM vault.create_secret(project_url,'dosely_project_url');
  PERFORM vault.create_secret(job_secret,'dosely_job_secret');
END;
$setup$;
SELECT cron.schedule('dosely-reports','* * * * *',$job$
  SELECT net.http_post(
    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='dosely_project_url')||'/functions/v1/dosely-jobs',
    headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||(SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='dosely_job_secret')),
    body := '{"kind":"reports"}'::jsonb, timeout_milliseconds := 60000
  );
$job$);
-- Retry once an hour. The storage worker only writes one encrypted file a day.
SELECT cron.schedule('dosely-backups','15 * * * *',$job$
  SELECT net.http_post(
    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='dosely_project_url')||'/functions/v1/dosely-jobs',
    headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||(SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='dosely_job_secret')),
    body := '{"kind":"backup"}'::jsonb, timeout_milliseconds := 60000
  );
$job$);
COMMIT;
