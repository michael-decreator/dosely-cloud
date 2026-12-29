-- Run once after 011. Existing active employees and all business data are retained.
BEGIN;
ALTER TABLE dosely_private.employee_invitations
  DROP CONSTRAINT IF EXISTS employee_invitations_state_check;
ALTER TABLE dosely_private.employee_invitations
  ADD CONSTRAINT employee_invitations_state_check CHECK(state IN ('pending','awaiting_approval','accepted','cancelled')),
  ADD COLUMN requested_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN requested_at timestamptz;
-- Old 64-character codes must not be usable with the new approval flow.
UPDATE dosely_private.employee_invitations SET expires_at=least(expires_at,now()) WHERE state='pending';
REVOKE EXECUTE ON FUNCTION public.employee_invite_valid(text,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION dosely_private.employee_snapshot(p_workspace UUID)
RETURNS JSONB LANGUAGE sql SECURITY INVOKER SET search_path = ''
AS $$
    SELECT jsonb_build_object(
        'workspaceId', p_workspace,
        'generatedAt', clock_timestamp(),
        'version', (extract(epoch FROM clock_timestamp()) * 1000000)::BIGINT,
        'employees', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', m.id, 'userId', m.user_id, 'employeeId', m.employee_id,
                'fullName', p.full_name, 'email', u.email, 'role', m.role,
                'status', m.status, 'createdAt', m.created_at, 'updatedAt', m.updated_at
            ) ORDER BY m.employee_id)
            FROM public.memberships m JOIN public.profiles p ON p.id = m.user_id
            JOIN auth.users u ON u.id = m.user_id WHERE m.workspace_id = p_workspace
        ), '[]'::jsonb),
        'invitations', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', i.id, 'employeeId', i.employee_id, 'fullName', i.full_name,
                'email', i.email, 'role', i.role,
                'status', CASE WHEN i.state='pending' AND i.expires_at <= now() THEN 'expired' ELSE i.state END,
                'createdAt', i.created_at, 'expiresAt', i.expires_at, 'requestedAt', i.requested_at
            ) ORDER BY i.created_at DESC)
            FROM dosely_private.employee_invitations i WHERE i.workspace_id = p_workspace
              AND i.state <> 'accepted'
        ), '[]'::jsonb),
        'activity', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', a.id, 'actorName', a.actor_name, 'actorEmployeeId', a.actor_employee_id,
                'actorRole', a.actor_role, 'action', a.action, 'targetEmployeeId', a.target_employee_id,
                'targetName', a.target_name, 'reason', a.reason, 'before', a.before_value,
                'after', a.after_value, 'createdAt', a.created_at
            ) ORDER BY a.created_at DESC)
            FROM (SELECT * FROM dosely_private.employee_audit WHERE workspace_id = p_workspace
                  ORDER BY created_at DESC LIMIT 100) a
        ), '[]'::jsonb)
    );
$$;


-- Reuse validated, audited owner actions, but enforce the new lifetime and
-- additional approval states inside the same transaction.
CREATE OR REPLACE FUNCTION dosely_data.employee_action(p_user uuid,p_action text,p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a jsonb; previous_sub text; answer jsonb; ws uuid;
 i dosely_private.employee_invitations%ROWTYPE; member public.memberships%ROWTYPE;
 reason text;
BEGIN
 a:=dosely_data.resolve_actor(p_user);
 IF a IS NULL OR a#>>'{user,role}' <> 'owner' THEN
  RAISE EXCEPTION 'Owner required' USING ERRCODE='42501';
 END IF;
 ws:=(a#>>'{workspace,id}')::uuid;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(ws::text,1));
 previous_sub:=current_setting('request.jwt.claim.sub',true);
 PERFORM set_config('request.jwt.claim.sub',p_user::text,true);
 IF p_action='invite' AND EXISTS(SELECT 1 FROM dosely_private.employee_invitations
   WHERE workspace_id=ws AND email=lower(btrim(p_payload->>'email')) AND state='awaiting_approval') THEN
   RAISE EXCEPTION 'Review the existing approval request first' USING ERRCODE='P0001';
 END IF;
 IF p_action IN ('approve','cancel') THEN
  SELECT * INTO i FROM dosely_private.employee_invitations WHERE workspace_id=ws
   AND id=(p_payload->>'targetId')::uuid FOR UPDATE;
 END IF;
 IF p_action='approve' THEN
  IF i.state IS DISTINCT FROM 'awaiting_approval' OR i.requested_by IS NULL THEN
   RAISE EXCEPTION 'No verified employee approval request' USING ERRCODE='P0001'; END IF;
  IF NOT EXISTS(SELECT 1 FROM auth.users WHERE id=i.requested_by
    AND email_confirmed_at IS NOT NULL AND lower(email)=i.email)
    OR EXISTS(SELECT 1 FROM public.memberships WHERE user_id=i.requested_by) THEN
    RAISE EXCEPTION 'Employee identity no longer eligible' USING ERRCODE='P0001'; END IF;
  INSERT INTO public.profiles(id,full_name) VALUES(i.requested_by,i.full_name)
   ON CONFLICT(id) DO UPDATE SET full_name=EXCLUDED.full_name,updated_at=now();
  INSERT INTO public.memberships(workspace_id,user_id,employee_id,role,status)
   VALUES(ws,i.requested_by,i.employee_id,i.role,'active') RETURNING * INTO member;
  UPDATE dosely_private.employee_invitations SET state='accepted',accepted_by=i.requested_by,resolved_at=now() WHERE id=i.id;
  PERFORM dosely_private.log_employee_change(ws,'employee_approved',member.id,i.employee_id,i.full_name,
   'Owner approved verified employee',jsonb_build_object('status','awaiting_approval'),
   jsonb_build_object('status','active','role',i.role));
  answer:=jsonb_build_object('invitationId',i.id);
 ELSIF p_action='cancel' AND i.state='awaiting_approval' THEN
  reason:=btrim(coalesce(p_payload->>'reason',''));
  IF char_length(reason) NOT BETWEEN 3 AND 500 THEN RAISE EXCEPTION 'Reason required' USING ERRCODE='22023'; END IF;
  UPDATE dosely_private.employee_invitations SET state='cancelled',resolved_at=now() WHERE id=i.id;
  PERFORM dosely_private.log_employee_change(ws,'invitation_rejected',i.id,i.employee_id,i.full_name,
   reason,jsonb_build_object('status','awaiting_approval'),jsonb_build_object('status','cancelled'));
  answer:=jsonb_build_object('invitationId',i.id);
 ELSE
  answer:=dosely_private.manage_employees(ws,p_action,p_payload);
  IF p_action='invite' THEN
   UPDATE dosely_private.employee_invitations SET expires_at=created_at+interval '15 minutes'
    WHERE workspace_id=ws AND id=(answer->>'invitationId')::uuid;
  END IF;
 END IF;
 answer:=jsonb_set(answer,'{snapshot}',dosely_private.employee_snapshot(ws),true);
 PERFORM set_config('request.jwt.claim.sub',coalesce(previous_sub,''),true);
 -- Read-only directory refresh calls need not rewrite the mirrors.
 IF p_action<>'list' THEN PERFORM dosely_data.refresh_directory(); END IF;
 RETURN answer;
END; $$;
REVOKE ALL ON FUNCTION dosely_data.employee_action(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION dosely_data.employee_action(uuid,text,jsonb) TO dosely_backend;

-- Verified code redemption creates a request only, never an active membership.
CREATE OR REPLACE FUNCTION dosely_data.activate_invited(p_user uuid,p_hash text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE i dosely_private.employee_invitations%ROWTYPE; ws uuid; email_address text;
BEGIN
 SELECT lower(email) INTO email_address FROM auth.users WHERE id=p_user AND email_confirmed_at IS NOT NULL;
 IF email_address IS NULL THEN RAISE EXCEPTION 'Verified email required' USING ERRCODE='42501'; END IF;
 SELECT e.workspace_id INTO ws FROM dosely_private.employee_invitations e
 JOIN dosely_data.workspaces w ON w.id=e.workspace_id::text
 WHERE e.token_hash=p_hash AND e.email=email_address;
 IF ws IS NULL THEN RAISE EXCEPTION 'Invitation not valid' USING ERRCODE='P0001'; END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(ws::text,1));
 SELECT * INTO i FROM dosely_private.employee_invitations WHERE workspace_id=ws
 AND token_hash=p_hash AND email=email_address FOR UPDATE;
 IF i.state='awaiting_approval' AND i.requested_by=p_user THEN
  RETURN jsonb_build_object('status','awaiting_approval');
 END IF;
 IF i.state IS DISTINCT FROM 'pending' OR i.expires_at<=now() THEN
  RAISE EXCEPTION 'Invitation expired or already used' USING ERRCODE='P0001'; END IF;
 IF EXISTS(SELECT 1 FROM public.memberships WHERE user_id=p_user)
 OR NOT EXISTS(SELECT 1 FROM public.memberships WHERE workspace_id=ws AND role='owner' AND status='active') THEN
  RAISE EXCEPTION 'Account not eligible' USING ERRCODE='P0001'; END IF;
 UPDATE dosely_private.employee_invitations SET state='awaiting_approval',requested_by=p_user,requested_at=now() WHERE id=i.id;
 RETURN jsonb_build_object('status','awaiting_approval');
END; $$;
REVOKE ALL ON FUNCTION dosely_data.activate_invited(uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION dosely_data.activate_invited(uuid,text) TO dosely_backend;
-- No older direct acceptance RPC may bypass approval.
REVOKE EXECUTE ON FUNCTION public.accept_employee_invite(text),dosely_private.accept_employee_invite(text)
 FROM PUBLIC,anon,authenticated,service_role,dosely_backend;

-- Private, owner-only alerts. No invitation hashes or credentials returned.
CREATE FUNCTION dosely_data.employee_approval_alerts(p_user uuid,p_page integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE a jsonb; ws uuid; total integer; pages integer; page integer; entries jsonb;
BEGIN
 a:=dosely_data.resolve_actor(p_user);
 IF a IS NULL OR a#>>'{user,role}' <> 'owner' THEN RAISE EXCEPTION 'Owner required' USING ERRCODE='42501'; END IF;
 ws:=(a#>>'{workspace,id}')::uuid;
 SELECT count(*) INTO total FROM dosely_private.employee_invitations WHERE workspace_id=ws AND state='awaiting_approval';
 pages:=greatest(1,ceil(total/20.0)::integer); page:=greatest(1,least(pages,p_page));
 SELECT coalesce(jsonb_agg(to_jsonb(q) ORDER BY q.requested_at DESC,q.id),'[]'::jsonb) INTO entries FROM (
  SELECT id,full_name AS name,email,role,employee_id,requested_at FROM dosely_private.employee_invitations
   WHERE workspace_id=ws AND state='awaiting_approval' ORDER BY requested_at DESC,id LIMIT 20 OFFSET ((page-1)*20)
 ) q;
 RETURN jsonb_build_object('count',total,'rows',entries,'pages',pages,'page',page);
END; $$;
REVOKE ALL ON FUNCTION dosely_data.employee_approval_alerts(uuid,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION dosely_data.employee_approval_alerts(uuid,integer) TO dosely_backend;
COMMIT;
