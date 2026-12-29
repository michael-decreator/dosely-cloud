-- Run after 008 and 009. Restricted runtime grants, staff admin entry points,
-- short-lived report queue and per-user confirmation limits.
BEGIN;
GRANT SELECT, INSERT, UPDATE ON dosely_data.email_report_settings TO dosely_backend;
GRANT SELECT, INSERT, UPDATE, DELETE ON dosely_data.email_report_jobs TO dosely_backend;
CREATE POLICY internal_reports ON dosely_data.email_report_settings TO dosely_backend USING (true) WITH CHECK (true);
CREATE POLICY internal_report_jobs ON dosely_data.email_report_jobs TO dosely_backend USING (true) WITH CHECK (true);
GRANT USAGE ON SEQUENCE dosely_data.email_report_jobs_rowid_seq TO dosely_backend;

-- Do not let a browser call the original owner mutations directly, bypassing
-- password confirmation. A trusted backend supplies the Auth-verified actor.
REVOKE EXECUTE ON FUNCTION public.manage_employees(uuid,text,jsonb),
 dosely_private.manage_employees(uuid,text,jsonb) FROM PUBLIC, anon, authenticated, service_role;
CREATE FUNCTION dosely_data.employee_action(p_user uuid,p_action text,p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a jsonb; previous_sub text; answer jsonb;
BEGIN
 a:=dosely_data.resolve_actor(p_user);
 IF a IS NULL OR a#>>'{user,role}' <> 'owner' THEN
  RAISE EXCEPTION 'Owner required' USING ERRCODE='42501';
 END IF;
 previous_sub:=current_setting('request.jwt.claim.sub',true);
 PERFORM set_config('request.jwt.claim.sub',p_user::text,true);
 answer:=dosely_private.manage_employees((a#>>'{workspace,id}')::uuid,p_action,p_payload);
 PERFORM set_config('request.jwt.claim.sub',coalesce(previous_sub,''),true);
 PERFORM dosely_data.refresh_directory();
 RETURN answer;
END; $$;
REVOKE ALL ON FUNCTION dosely_data.employee_action(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION dosely_data.employee_action(uuid,text,jsonb) TO dosely_backend;

-- Only pending invitations for the bound pharmacy can start account creation.
CREATE FUNCTION dosely_data.invited_workspace(p_email text,p_hash text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT w.name FROM dosely_private.employee_invitations i
 JOIN dosely_data.workspaces w ON w.id=i.workspace_id::text
 WHERE i.email=lower(btrim(p_email)) AND i.token_hash=p_hash
 AND i.state='pending' AND i.expires_at>now()
 LIMIT 1
$$;
REVOKE ALL ON FUNCTION dosely_data.invited_workspace(text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION dosely_data.invited_workspace(text,text) TO dosely_backend;

REVOKE EXECUTE ON FUNCTION public.accept_employee_invite(text),
 dosely_private.accept_employee_invite(text) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION dosely_data.activate_invited(p_user uuid,p_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE answer jsonb; previous_sub text;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM dosely_private.employee_invitations i
 JOIN dosely_data.workspaces w ON w.id=i.workspace_id::text
 JOIN auth.users u ON u.id=p_user AND lower(u.email)=i.email
 WHERE i.token_hash=p_hash AND u.email_confirmed_at IS NOT NULL) THEN
 RAISE EXCEPTION 'Invitation not valid' USING ERRCODE='42501'; END IF;
 previous_sub:=current_setting('request.jwt.claim.sub',true);
 PERFORM set_config('request.jwt.claim.sub',p_user::text,true);
 answer:=dosely_private.accept_employee_invite(p_hash);
 PERFORM set_config('request.jwt.claim.sub',coalesce(previous_sub,''),true);
 PERFORM dosely_data.refresh_directory();
 RETURN answer;
END; $$;
REVOKE ALL ON FUNCTION dosely_data.activate_invited(uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION dosely_data.activate_invited(uuid,text) TO dosely_backend;

CREATE TABLE dosely_data.confirmation_limits (
 scope text PRIMARY KEY, start_at timestamptz NOT NULL, attempts integer NOT NULL CHECK(attempts>0)
);
ALTER TABLE dosely_data.confirmation_limits ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON dosely_data.confirmation_limits TO dosely_backend;
CREATE POLICY server_confirmation_limits ON dosely_data.confirmation_limits TO dosely_backend USING(true) WITH CHECK(true);
COMMIT;
