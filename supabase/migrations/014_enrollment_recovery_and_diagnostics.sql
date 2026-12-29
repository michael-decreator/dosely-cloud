-- Run after 013. No existing accounts or business records are removed.
BEGIN;
DO $$
BEGIN
 IF to_regclass('dosely_data.alert_reads') IS NULL
 OR to_regprocedure('dosely_data.complete_enrollment(uuid)') IS NULL
 THEN RAISE EXCEPTION 'Apply migration 013_registration_and_alert_reads.sql first'; END IF;
END $$;

-- Recover a public application whose Auth confirmation succeeded but whose
-- completion request did not reach the Edge Function. Never create a membership,
-- promote an owner, resurrect rejected applications, or import arbitrary Auth users.
CREATE OR REPLACE FUNCTION dosely_data.reconcile_verified_public_requests(p_owner uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a jsonb; ws uuid; changed integer;
BEGIN
 a:=dosely_data.resolve_actor(p_owner);
 IF a IS NULL OR a#>>'{user,role}' <> 'owner' THEN
  RAISE EXCEPTION 'Owner required' USING ERRCODE='42501';
 END IF;
 ws:=(a#>>'{workspace,id}')::uuid;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(ws::text,1));
 UPDATE dosely_private.employee_invitations i
 SET state='awaiting_approval', requested_at=greatest(i.created_at,u.email_confirmed_at)
 FROM auth.users u
 WHERE i.workspace_id=ws AND i.mode='public' AND i.role IN ('staff','manager')
  AND i.state='pending' AND i.requested_by=u.id AND lower(u.email)=i.email
  AND u.email_confirmed_at IS NOT NULL AND u.email_confirmed_at<=i.expires_at
  AND NOT EXISTS(SELECT 1 FROM public.memberships m WHERE m.user_id=u.id);
 GET DIAGNOSTICS changed=ROW_COUNT;
 RETURN changed;
END; $$;
REVOKE ALL ON FUNCTION dosely_data.reconcile_verified_public_requests(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION dosely_data.reconcile_verified_public_requests(uuid) TO dosely_backend;
COMMIT;
