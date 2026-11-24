-- Follow-up to 20261124163000: Supabase Auth was not reliably retaining the
-- school_admin_created marker, and the legacy trigger still raised
-- "No eligible school account matches this email address" for admin-created
-- Auth users. Admin-created users are confirmed at insert time, and there is
-- no public self-signup flow in the app, so no-match Auth inserts must be
-- allowed to complete. The campus API then inserts the school user with
-- auth_user_id already set. Linking still happens when a school user already
-- exists, and platform-owner invite membership is still handled first.
CREATE OR REPLACE FUNCTION public.link_auth_user_to_school_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  matched_user_id bigint;
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.platform_owner_invites AS poi
    WHERE poi.email = lower(btrim(NEW.email))
      AND poi.is_active
  ) THEN
    INSERT INTO public.platform_memberships (
      auth_user_id, platform_role, is_active
    )
    VALUES (NEW.id, 'saas_owner', true)
    ON CONFLICT (auth_user_id)
    DO UPDATE SET
      platform_role = 'saas_owner',
      is_active = true;

    RETURN NEW;
  END IF;

  IF coalesce(NEW.raw_user_meta_data->>'school_admin_created', '') = 'true'
     OR NEW.email_confirmed_at IS NOT NULL THEN
    RETURN NEW;
  END IF;

  SELECT u.id
  INTO matched_user_id
  FROM public.users AS u
  WHERE lower(btrim(u.email)) = lower(btrim(NEW.email))
    AND u.auth_user_id IS NULL
  LIMIT 1;

  IF matched_user_id IS NULL THEN
    RETURN NEW;
  END IF;

  UPDATE public.users
  SET auth_user_id = NEW.id
  WHERE id = matched_user_id
    AND auth_user_id IS NULL;

  RETURN NEW;
END;
$function$;
