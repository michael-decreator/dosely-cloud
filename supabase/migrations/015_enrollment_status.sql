-- Clear and authoritative enrollment outcomes. No account or business data deleted.
BEGIN;
CREATE OR REPLACE FUNCTION dosely_data.complete_enrollment(p_user uuid) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE ws uuid; address text; confirmed_at timestamptz; i dosely_private.employee_invitations%ROWTYPE; member public.memberships%ROWTYPE; previous_sub text;
BEGIN
 SELECT id::uuid INTO STRICT ws FROM dosely_data.workspaces;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(ws::text,1));
 SELECT lower(email),email_confirmed_at INTO address,confirmed_at FROM auth.users WHERE id=p_user AND email_confirmed_at IS NOT NULL;
 IF address IS NULL THEN RETURN jsonb_build_object('status','unverified'); END IF;
 SELECT * INTO member FROM public.memberships WHERE user_id=p_user AND workspace_id=ws;
 IF member.id IS NOT NULL THEN RETURN jsonb_build_object('status',member.status); END IF;
 SELECT * INTO i FROM dosely_private.employee_invitations WHERE workspace_id=ws AND requested_by=p_user AND email=address AND mode IN ('public','direct') AND state IN ('pending','awaiting_approval') ORDER BY (mode='direct') DESC,created_at DESC LIMIT 1 FOR UPDATE;
 IF i.id IS NULL THEN
  SELECT * INTO i FROM dosely_private.employee_invitations WHERE workspace_id=ws AND requested_by=p_user AND email=address
   ORDER BY created_at DESC LIMIT 1;
  IF i.state='cancelled' THEN RETURN jsonb_build_object('status','cancelled'); END IF;
  RETURN jsonb_build_object('status','none');
 END IF;
 IF i.state='awaiting_approval' THEN RETURN jsonb_build_object('status','awaiting_approval'); END IF;
 IF confirmed_at>i.expires_at OR (i.mode='direct' AND i.expires_at<=now()) THEN RETURN jsonb_build_object('status','expired'); END IF;
 IF i.mode='public' THEN
  UPDATE dosely_private.employee_invitations SET state='awaiting_approval',requested_at=greatest(i.created_at,confirmed_at) WHERE id=i.id;
  RETURN jsonb_build_object('status','awaiting_approval');
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.memberships m JOIN auth.users u ON u.id=m.user_id WHERE m.workspace_id=ws AND m.user_id=i.invited_by AND m.role='owner' AND m.status='active' AND u.email_confirmed_at IS NOT NULL)
 THEN RETURN jsonb_build_object('status','expired'); END IF;
 INSERT INTO public.profiles(id,full_name,phone) VALUES(p_user,i.full_name,i.phone)
  ON CONFLICT(id) DO UPDATE SET full_name=excluded.full_name,phone=excluded.phone,updated_at=now();
 INSERT INTO public.memberships(workspace_id,user_id,employee_id,role,status) VALUES(ws,p_user,i.employee_id,i.role,'active') RETURNING * INTO member;
 UPDATE dosely_private.employee_invitations SET state='accepted',accepted_by=p_user,resolved_at=now() WHERE id=i.id;
 previous_sub:=current_setting('request.jwt.claim.sub',true);
 PERFORM set_config('request.jwt.claim.sub',i.invited_by::text,true);
 PERFORM dosely_private.log_employee_change(ws,'invitation_accepted',member.id,i.employee_id,i.full_name,'Verified private invitation',NULL,jsonb_build_object('status','active','role',i.role));
 PERFORM set_config('request.jwt.claim.sub',coalesce(previous_sub,''),true);
 PERFORM dosely_data.refresh_directory();
 RETURN jsonb_build_object('status','active');
END; $$;
REVOKE ALL ON FUNCTION dosely_data.complete_enrollment(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION dosely_data.complete_enrollment(uuid) TO dosely_backend;
COMMIT;
