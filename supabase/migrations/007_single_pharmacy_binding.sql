-- Private identity binding for the Phase 20 backend.
-- Apply only after 001–006 in a staging project. This does not choose an owner
-- automatically, change public registration, or delete any existing account.
BEGIN;

-- Refresh from the authoritative cloud account directory. Not callable by the
-- browser. Historical mirrors remain for ledger references; no password data.
CREATE FUNCTION dosely_data.refresh_directory() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE w uuid;
BEGIN
 SELECT id::uuid INTO w FROM dosely_data.workspaces;
 IF w IS NULL THEN RAISE EXCEPTION 'Pharmacy not bound' USING ERRCODE='55000'; END IF;

 INSERT INTO dosely_data.users(id,full_name,email,phone,created_at,updated_at)
 SELECT p.id::text,p.full_name,a.email, p.phone,
 to_char(p.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
 to_char(p.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
 FROM public.profiles p JOIN auth.users a ON a.id=p.id
 JOIN public.memberships m ON m.user_id=p.id AND m.workspace_id=w
 WHERE a.email IS NOT NULL
 ON CONFLICT(id) DO UPDATE SET full_name=excluded.full_name,email=excluded.email,
 phone=excluded.phone,updated_at=excluded.updated_at;

 INSERT INTO dosely_data.memberships(id,workspace_id,user_id,employee_id,role,status,created_at,updated_at)
 SELECT m.id::text,m.workspace_id::text,m.user_id::text,m.employee_id,m.role,
 CASE WHEN a.email_confirmed_at IS NULL OR a.email IS NULL THEN 'deactivated' ELSE m.status END,
 to_char(m.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
 to_char(m.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
 FROM public.memberships m JOIN auth.users a ON a.id=m.user_id
 JOIN dosely_data.users u ON u.id=m.user_id::text WHERE m.workspace_id=w
 ON CONFLICT(id) DO UPDATE SET employee_id=excluded.employee_id,role=excluded.role,
 status=excluded.status,updated_at=excluded.updated_at
 WHERE (memberships.employee_id,memberships.role,memberships.status,memberships.updated_at)
 IS DISTINCT FROM (excluded.employee_id,excluded.role,excluded.status,excluded.updated_at);

 UPDATE dosely_data.memberships d SET status='deactivated',
 updated_at=to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
 WHERE d.workspace_id=w::text AND d.status<>'deactivated' AND NOT EXISTS(
 SELECT 1 FROM public.memberships m JOIN auth.users a ON a.id=m.user_id
 WHERE m.id::text=d.id AND m.workspace_id=w AND a.email IS NOT NULL AND a.email_confirmed_at IS NOT NULL);

END; $$;

-- Explicitly bind one existing confirmed owner and their workspace as a
-- privileged setup action. A second binding is rejected, not silently switched.
CREATE FUNCTION dosely_data.bind_pharmacy(p_workspace uuid,p_owner uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE selected_id text;
BEGIN
 PERFORM pg_catalog.pg_advisory_xact_lock(200026);
 SELECT id INTO selected_id FROM dosely_data.workspaces;
 IF selected_id IS NOT NULL AND selected_id<>p_workspace::text THEN
   RAISE EXCEPTION 'Another pharmacy is already bound' USING ERRCODE='23514';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.memberships m JOIN auth.users a ON a.id=m.user_id
 WHERE m.workspace_id=p_workspace AND m.user_id=p_owner AND m.role='owner'
 AND m.status='active' AND a.email_confirmed_at IS NOT NULL AND a.email IS NOT NULL) THEN
   RAISE EXCEPTION 'A verified active owner is required' USING ERRCODE='42501';
 END IF;
 INSERT INTO dosely_data.workspaces(id,name,email,phone,address,created_at,updated_at)
 SELECT id::text,name,email,phone,address,
 to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
 to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
 FROM public.workspaces WHERE id=p_workspace
 ON CONFLICT(id) DO NOTHING;
 INSERT INTO dosely_data.workspace_settings(workspace_id,currency,timezone,expiry_warning_days,updated_at)
 SELECT workspace_id::text,currency,timezone,expiry_warning_days,
 to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
 FROM public.workspace_settings WHERE workspace_id=p_workspace
 ON CONFLICT(workspace_id) DO NOTHING;
 INSERT INTO dosely_data.workspace_revision(workspace_id,revision) VALUES(p_workspace::text,0)
 ON CONFLICT(workspace_id) DO NOTHING;
 PERFORM dosely_data.refresh_directory();
END; $$;

-- Trusted backend use only. Never let a browser provide p_user_id: derive it
-- from Supabase Auth's validated access token on each request. The current
-- membership and email verification are checked against the authoritative tables
-- even if a previously mirrored membership is stale.
CREATE FUNCTION dosely_data.resolve_actor(p_user_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 SELECT jsonb_build_object(
 'user',jsonb_build_object('id',u.id,'fullName',p.full_name,'email',u.email,'role',m.role,'employeeId',m.employee_id),
 'membershipId',m.id,'workspace',jsonb_build_object('id',w.id,'name',w.name),
 'denied',COALESCE(ep.denied_json::jsonb,'[]'::jsonb)
 )
 FROM auth.users u JOIN public.profiles p ON p.id=u.id
 JOIN public.memberships m ON m.user_id=u.id
 JOIN dosely_data.workspaces w ON w.id=m.workspace_id::text
 LEFT JOIN dosely_data.employee_permissions ep ON ep.workspace_id=w.id AND ep.membership_id=m.id::text
 WHERE u.id=p_user_id AND m.status='active' AND u.email_confirmed_at IS NOT NULL AND u.email IS NOT NULL;
$$;

REVOKE ALL ON FUNCTION dosely_data.bind_pharmacy(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION dosely_data.refresh_directory() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION dosely_data.resolve_actor(uuid) FROM PUBLIC, anon, authenticated;
-- Grant only these identity functions. Table access will be added to the
-- dedicated backend connection after the API and authorization tests pass.
GRANT USAGE ON SCHEMA dosely_data TO service_role;
GRANT EXECUTE ON FUNCTION dosely_data.refresh_directory(), dosely_data.resolve_actor(uuid) TO service_role;
COMMIT;
