-- Activation only (after explicit binding and staging API tests).
-- This blocks new public business creation without affecting existing records
-- or employee invitation acceptance. It is deliberately separate from the
-- additive foundation migration.
BEGIN;
DO $$
BEGIN
 IF (SELECT count(*) FROM dosely_data.workspaces) <> 1 THEN
  RAISE EXCEPTION 'Bind the intended pharmacy before disabling registration';
 END IF;
END $$;
REVOKE EXECUTE ON FUNCTION public.create_owner_workspace(text,text)
 FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION dosely_private.create_owner_workspace(text,text)
 FROM PUBLIC, anon, authenticated;
COMMIT;
