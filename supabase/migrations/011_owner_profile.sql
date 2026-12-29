-- Additive upgrade for already-installed Dosely Cloud (001-010).
-- Run as the project database administrator, not a browser role.
BEGIN;
ALTER TABLE dosely_data.security_events DROP CONSTRAINT IF EXISTS security_events_event_type_check;
ALTER TABLE dosely_data.security_events ADD CONSTRAINT security_events_event_type_check
 CHECK(event_type IN ('permission_changed','access_denied','profile_updated'));

CREATE OR REPLACE FUNCTION dosely_data.update_owner_profile(
 p_actor uuid,p_full_name text,p_personal_phone text,p_pharmacy_name text,
 p_pharmacy_email text,p_pharmacy_phone text,p_pharmacy_address text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a jsonb; ws uuid;
BEGIN
 PERFORM pg_catalog.pg_advisory_xact_lock(200026);
 a:=dosely_data.resolve_actor(p_actor);
 IF a IS NULL OR a#>>'{user,role}' <> 'owner' THEN
  RAISE EXCEPTION 'Active owner required' USING ERRCODE='42501';
 END IF;
 ws:=(a#>>'{workspace,id}')::uuid;
 IF p_full_name IS NULL OR length(btrim(p_full_name)) NOT BETWEEN 2 AND 120
  OR p_pharmacy_name IS NULL OR length(btrim(p_pharmacy_name)) NOT BETWEEN 2 AND 120
  OR length(coalesce(p_personal_phone,''))>40 OR length(coalesce(p_pharmacy_phone,''))>40
  OR length(coalesce(p_pharmacy_email,''))>254 OR length(coalesce(p_pharmacy_address,''))>500 THEN
  RAISE EXCEPTION 'Invalid profile details' USING ERRCODE='22023';
 END IF;
 UPDATE public.profiles SET full_name=btrim(p_full_name),
  phone=nullif(btrim(p_personal_phone),''),updated_at=now() WHERE id=p_actor;
 UPDATE public.workspaces SET name=btrim(p_pharmacy_name),
  email=nullif(btrim(p_pharmacy_email),''),phone=nullif(btrim(p_pharmacy_phone),''),
  address=nullif(btrim(p_pharmacy_address),''),updated_at=now() WHERE id=ws;
 UPDATE dosely_data.workspaces SET name=btrim(p_pharmacy_name),
  email=nullif(btrim(p_pharmacy_email),''),phone=nullif(btrim(p_pharmacy_phone),''),
  address=nullif(btrim(p_pharmacy_address),''),
  updated_at=to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  WHERE id=ws::text;
 PERFORM dosely_data.refresh_directory();
END;
$$;
REVOKE ALL ON FUNCTION dosely_data.update_owner_profile(uuid,text,text,text,text,text,text)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION dosely_data.update_owner_profile(uuid,text,text,text,text,text,text)
 TO dosely_backend;
COMMIT;
