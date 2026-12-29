-- Requires 012. Retains existing accounts and pending requests.
BEGIN;
ALTER TABLE dosely_private.employee_invitations DROP CONSTRAINT employee_invitations_role_check;
ALTER TABLE dosely_private.employee_invitations
 ADD CONSTRAINT employee_invitations_role_check CHECK(role IN ('staff','manager','owner')),
 ADD COLUMN mode text NOT NULL DEFAULT 'legacy' CHECK(mode IN ('legacy','public','direct')),
 ADD COLUMN phone text,
 ADD COLUMN owner_code_hash text CHECK(owner_code_hash ~ '^[a-f0-9]{64}$'),
 ADD CONSTRAINT owner_direct_only CHECK(role<>'owner' OR (mode='direct' AND owner_code_hash IS NOT NULL));
CREATE TABLE dosely_data.alert_reads(
 workspace_id text NOT NULL REFERENCES dosely_data.workspaces(id) ON DELETE CASCADE,
 user_id text NOT NULL, kind text NOT NULL CHECK(kind IN ('expiry','stock','refunds','approvals')),
 alert_key text NOT NULL, PRIMARY KEY(workspace_id,user_id,kind,alert_key)
);
ALTER TABLE dosely_data.alert_reads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON dosely_data.alert_reads FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,DELETE ON dosely_data.alert_reads TO dosely_backend;
CREATE POLICY alert_reads_backend ON dosely_data.alert_reads FOR ALL TO dosely_backend USING(true) WITH CHECK(true);

CREATE FUNCTION dosely_private.enrollment_next_id(ws uuid) RETURNS text
 LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$
 SELECT 'EMP'||lpad(n::text,greatest(3,length(n::text)),'0') FROM (
 SELECT coalesce(max(n),0)+1 AS n FROM (
  SELECT substring(employee_id FROM '^EMP([0-9]{1,8})$')::int AS n FROM public.memberships WHERE workspace_id=ws
  UNION ALL SELECT substring(employee_id FROM '^EMP([0-9]{1,8})$')::int FROM dosely_private.employee_invitations WHERE workspace_id=ws
 ) ids) v;
$$;
REVOKE ALL ON FUNCTION dosely_private.enrollment_next_id(uuid) FROM PUBLIC,anon,authenticated,service_role;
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
                'fullName', p.full_name, 'phone', p.phone, 'email', u.email, 'role', m.role,
                'status', m.status, 'createdAt', m.created_at, 'updatedAt', m.updated_at
            ) ORDER BY m.employee_id)
            FROM public.memberships m JOIN public.profiles p ON p.id = m.user_id
            JOIN auth.users u ON u.id = m.user_id WHERE m.workspace_id = p_workspace
        ), '[]'::jsonb),
        'invitations', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', i.id, 'employeeId', i.employee_id, 'fullName', i.full_name,
                'email', i.email, 'phone', i.phone, 'mode', i.mode, 'role', i.role,
                'status', CASE WHEN i.state='pending' AND i.expires_at <= now() THEN 'expired' ELSE i.state END,
                'createdAt', i.created_at, 'expiresAt', i.expires_at, 'requestedAt', i.requested_at
            ) ORDER BY i.created_at DESC)
            FROM dosely_private.employee_invitations i WHERE i.workspace_id = p_workspace
              AND i.state <> 'accepted' AND NOT (i.mode='public' AND i.state IN ('pending','cancelled'))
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


CREATE OR REPLACE FUNCTION dosely_data.employee_action(p_user uuid,p_action text,p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a jsonb; previous_sub text; answer jsonb; ws uuid;
 i dosely_private.employee_invitations%ROWTYPE; member public.memberships%ROWTYPE;
 reason text; selected_role text; address text;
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
 IF p_action='direct-invite' THEN
  address:=lower(btrim(p_payload->>'email')); selected_role:=p_payload->>'role';
  IF address IS NULL OR length(address)>254 OR address !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
    OR selected_role IS NULL OR selected_role NOT IN ('owner','staff','manager')
    OR coalesce(p_payload->>'tokenHash','') !~ '^[a-f0-9]{64}$'
    OR (selected_role='owner' AND coalesce(p_payload->>'codeHash','') !~ '^[a-f0-9]{64}$')
  THEN RAISE EXCEPTION 'Invalid invitation' USING ERRCODE='22023'; END IF;
  IF EXISTS(SELECT 1 FROM public.memberships m JOIN auth.users u ON u.id=m.user_id WHERE lower(u.email)=address)
    OR EXISTS(SELECT 1 FROM dosely_private.employee_invitations WHERE workspace_id=ws AND email=address
      AND (state='awaiting_approval' OR (state='pending' AND expires_at>now())))
  THEN RAISE EXCEPTION 'Resolve existing request first' USING ERRCODE='P0001'; END IF;
  INSERT INTO dosely_private.employee_invitations(workspace_id,employee_id,full_name,email,role,token_hash,owner_code_hash,invited_by,expires_at,mode)
   VALUES(ws,dosely_private.enrollment_next_id(ws),address,address,selected_role,p_payload->>'tokenHash',
    CASE WHEN selected_role='owner' THEN p_payload->>'codeHash' END,p_user,now()+CASE WHEN selected_role='owner' THEN interval '15 minutes' ELSE interval '24 hours' END,'direct')
   RETURNING * INTO i;
  PERFORM dosely_private.log_employee_change(ws,'employee_invited',i.id,i.employee_id,address,'Private invitation',NULL,jsonb_build_object('email',address,'role',i.role,'status','pending'));
  answer:=jsonb_build_object('invitationId',i.id);
 ELSIF p_action='approve' THEN
  IF i.state IS DISTINCT FROM 'awaiting_approval' OR i.requested_by IS NULL THEN
   RAISE EXCEPTION 'No verified employee approval request' USING ERRCODE='P0001'; END IF;
  IF NOT EXISTS(SELECT 1 FROM auth.users WHERE id=i.requested_by
    AND email_confirmed_at IS NOT NULL AND lower(email)=i.email)
    OR EXISTS(SELECT 1 FROM public.memberships WHERE user_id=i.requested_by) THEN
    RAISE EXCEPTION 'Employee identity no longer eligible' USING ERRCODE='P0001'; END IF;
  selected_role:=coalesce(p_payload->>'role',i.role);
  IF selected_role NOT IN ('staff','manager') THEN RAISE EXCEPTION 'Invalid approval role' USING ERRCODE='22023'; END IF;
  INSERT INTO public.profiles(id,full_name,phone) VALUES(i.requested_by,i.full_name,i.phone)
   ON CONFLICT(id) DO UPDATE SET full_name=EXCLUDED.full_name,phone=coalesce(EXCLUDED.phone,public.profiles.phone),updated_at=now();
  INSERT INTO public.memberships(workspace_id,user_id,employee_id,role,status)
   VALUES(ws,i.requested_by,i.employee_id,selected_role,'active') RETURNING * INTO member;
  UPDATE dosely_private.employee_invitations SET state='accepted',role=selected_role,accepted_by=i.requested_by,resolved_at=now() WHERE id=i.id;
  PERFORM dosely_private.log_employee_change(ws,'employee_approved',member.id,i.employee_id,i.full_name,
   'Owner approved verified employee',jsonb_build_object('status','awaiting_approval'),
   jsonb_build_object('status','active','role',selected_role));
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

CREATE OR REPLACE FUNCTION dosely_data.activate_invited(p_user uuid,p_hash text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE i dosely_private.employee_invitations%ROWTYPE; ws uuid; email_address text;
BEGIN
 SELECT lower(email) INTO email_address FROM auth.users WHERE id=p_user AND email_confirmed_at IS NOT NULL;
 IF email_address IS NULL THEN RAISE EXCEPTION 'Verified email required' USING ERRCODE='42501'; END IF;
 SELECT e.workspace_id INTO ws FROM dosely_private.employee_invitations e
 JOIN dosely_data.workspaces w ON w.id=e.workspace_id::text
 WHERE e.mode='legacy' AND e.token_hash=p_hash AND e.email=email_address;
 IF ws IS NULL THEN RAISE EXCEPTION 'Invitation not valid' USING ERRCODE='P0001'; END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(ws::text,1));
 SELECT * INTO i FROM dosely_private.employee_invitations WHERE workspace_id=ws
 AND mode='legacy' AND token_hash=p_hash AND email=email_address FOR UPDATE;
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

-- Check the invite before creating an Auth account. Never return its secret.
CREATE FUNCTION dosely_data.enrollment_brand(p_email text,p_hash text,p_code text) RETURNS text
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE brand text;
BEGIN
 IF p_hash IS NULL THEN
  SELECT name INTO STRICT brand FROM dosely_data.workspaces;
  IF EXISTS(SELECT 1 FROM dosely_private.employee_invitations WHERE email=p_email AND mode='direct' AND state='pending' AND expires_at>now()) THEN
   RETURN NULL;
  END IF;
 ELSE
  SELECT w.name INTO brand FROM dosely_private.employee_invitations i
  JOIN dosely_data.workspaces w ON w.id=i.workspace_id::text
  JOIN public.memberships m ON m.workspace_id=i.workspace_id AND m.user_id=i.invited_by AND m.role='owner' AND m.status='active'
  WHERE i.mode='direct' AND i.token_hash=p_hash AND i.email=p_email AND i.state='pending' AND i.expires_at>now()
   AND (i.role<>'owner' OR i.owner_code_hash=p_code);
 END IF;
 RETURN brand;
END; $$;

CREATE FUNCTION dosely_data.prepare_enrollment(p_user uuid,p_name text,p_phone text,p_hash text,p_code text) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE ws uuid; address text; inviter uuid; i dosely_private.employee_invitations%ROWTYPE;
BEGIN
 SELECT id::uuid INTO STRICT ws FROM dosely_data.workspaces;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(ws::text,1));
 SELECT lower(email) INTO address FROM auth.users WHERE id=p_user;
 IF address IS NULL OR char_length(coalesce(p_name,'')) NOT BETWEEN 2 AND 120
 OR coalesce(p_phone,'') !~ '^[+0-9() .-]{7,40}$'
 OR EXISTS(SELECT 1 FROM public.memberships WHERE user_id=p_user)
 THEN RAISE EXCEPTION 'Account not eligible' USING ERRCODE='P0001'; END IF;
 IF EXISTS(SELECT 1 FROM dosely_private.employee_invitations WHERE workspace_id=ws AND email=address AND state='awaiting_approval') THEN
  RETURN jsonb_build_object('status','awaiting_approval');
 END IF;
 IF dosely_data.enrollment_brand(address,p_hash,p_code) IS NULL THEN RAISE EXCEPTION 'Invalid invite' USING ERRCODE='P0001'; END IF;
 IF p_hash IS NOT NULL THEN
  SELECT * INTO STRICT i FROM dosely_private.employee_invitations WHERE workspace_id=ws AND token_hash=p_hash AND email=address AND mode='direct' AND state='pending' FOR UPDATE;
  UPDATE dosely_private.employee_invitations SET requested_by=p_user,full_name=p_name,phone=p_phone WHERE id=i.id;
 ELSE
  -- Reuse an outstanding application; never convert public signup into an owner grant.
  SELECT * INTO i FROM dosely_private.employee_invitations WHERE workspace_id=ws AND email=address AND mode='public' AND state='pending' ORDER BY created_at DESC LIMIT 1 FOR UPDATE;
  IF i.id IS NOT NULL THEN
   UPDATE dosely_private.employee_invitations SET requested_by=p_user,full_name=p_name,phone=p_phone,expires_at=now()+interval '24 hours' WHERE id=i.id;
  ELSE
   SELECT user_id INTO STRICT inviter FROM public.memberships WHERE workspace_id=ws AND status='active' AND role='owner' ORDER BY employee_id LIMIT 1;
   INSERT INTO dosely_private.employee_invitations(workspace_id,employee_id,full_name,email,phone,role,mode,token_hash,invited_by,requested_by,expires_at)
   VALUES(ws,dosely_private.enrollment_next_id(ws),p_name,address,p_phone,'staff','public',replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-',''),inviter,p_user,now()+interval '24 hours');
  END IF;
 END IF;
 RETURN jsonb_build_object('status','pending');
END; $$;

CREATE FUNCTION dosely_data.complete_enrollment(p_user uuid) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE ws uuid; address text; i dosely_private.employee_invitations%ROWTYPE; member public.memberships%ROWTYPE; previous_sub text;
BEGIN
 SELECT id::uuid INTO STRICT ws FROM dosely_data.workspaces;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(ws::text,1));
 SELECT lower(email) INTO address FROM auth.users WHERE id=p_user AND email_confirmed_at IS NOT NULL;
 IF address IS NULL THEN RETURN jsonb_build_object('status','unverified'); END IF;
 SELECT * INTO member FROM public.memberships WHERE user_id=p_user AND workspace_id=ws;
 IF member.id IS NOT NULL THEN RETURN jsonb_build_object('status',member.status); END IF;
 SELECT * INTO i FROM dosely_private.employee_invitations WHERE workspace_id=ws AND requested_by=p_user AND email=address AND mode IN ('public','direct') AND state IN ('pending','awaiting_approval') ORDER BY (mode='direct') DESC,created_at DESC LIMIT 1 FOR UPDATE;
 IF i.id IS NULL THEN RETURN jsonb_build_object('status','none'); END IF;
 IF i.state='awaiting_approval' THEN RETURN jsonb_build_object('status','awaiting_approval'); END IF;
 IF i.expires_at<=now() THEN RETURN jsonb_build_object('status','expired'); END IF;
 IF i.mode='public' THEN
  UPDATE dosely_private.employee_invitations SET state='awaiting_approval',requested_at=now() WHERE id=i.id;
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
REVOKE ALL ON FUNCTION dosely_data.enrollment_brand(text,text,text),dosely_data.prepare_enrollment(uuid,text,text,text,text),dosely_data.complete_enrollment(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION dosely_data.enrollment_brand(text,text,text),dosely_data.prepare_enrollment(uuid,text,text,text,text),dosely_data.complete_enrollment(uuid) TO dosely_backend;
CREATE OR REPLACE FUNCTION dosely_data.employee_approval_alerts(p_user uuid,p_page integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE a jsonb; ws uuid; total integer; unread integer; pages integer; page integer; entries jsonb;
BEGIN
 a:=dosely_data.resolve_actor(p_user);
 IF a IS NULL OR a#>>'{user,role}' <> 'owner' THEN RAISE EXCEPTION 'Owner required' USING ERRCODE='42501'; END IF;
 ws:=(a#>>'{workspace,id}')::uuid;
 SELECT count(*) INTO total FROM dosely_private.employee_invitations WHERE workspace_id=ws AND state='awaiting_approval';
 SELECT count(*) INTO unread FROM dosely_private.employee_invitations i WHERE i.workspace_id=ws AND i.state='awaiting_approval'
 AND NOT EXISTS(SELECT 1 FROM dosely_data.alert_reads r WHERE r.workspace_id=ws::text AND r.user_id=p_user::text AND r.kind='approvals' AND r.alert_key=i.id::text);
 pages:=greatest(1,ceil(total/20.0)::integer); page:=greatest(1,least(pages,p_page));
 SELECT coalesce(jsonb_agg(to_jsonb(q) ORDER BY q.requested_at DESC,q.id),'[]'::jsonb) INTO entries FROM (
  SELECT i.id,full_name AS name,email,phone,role,employee_id,requested_at,i.id::text AS alert_key, EXISTS(SELECT 1 FROM dosely_data.alert_reads r WHERE r.workspace_id=ws::text AND r.user_id=p_user::text AND r.kind='approvals' AND r.alert_key=i.id::text) AS is_read FROM dosely_private.employee_invitations i
   WHERE workspace_id=ws AND state='awaiting_approval' ORDER BY requested_at DESC,id LIMIT 20 OFFSET ((page-1)*20)
 ) q;
 RETURN jsonb_build_object('count',total,'unread',unread,'rows',entries,'pages',pages,'page',page);
END; $$;
REVOKE ALL ON FUNCTION dosely_data.employee_approval_alerts(uuid,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION dosely_data.employee_approval_alerts(uuid,integer) TO dosely_backend;
COMMIT;
