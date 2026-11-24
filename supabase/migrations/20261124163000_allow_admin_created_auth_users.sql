-- The legacy auth-users trigger links self-service signups to a school account
-- that already exists in public.users. The campus API uses auth.admin.createUser
-- first and inserts the school user afterwards with auth_user_id already set,
-- so the trigger's "no eligible school account" exception aborted every admin
-- user creation with "Database error creating new user".
--
-- Mark API-created Auth users with school_admin_created and let the trigger
-- return early for them. Platform-owner invite linking and normal self-service
-- signup linking keep their existing behavior.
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

  IF coalesce(NEW.raw_user_meta_data->>'school_admin_created', '') = 'true' THEN
    RETURN NEW;
  END IF;

  SELECT u.id
  INTO matched_user_id
  FROM public.users AS u
  WHERE lower(btrim(u.email)) = lower(btrim(NEW.email))
    AND u.auth_user_id IS NULL
  LIMIT 1;

  IF matched_user_id IS NULL THEN
    IF EXISTS (
      SELECT 1
      FROM public.users AS u
      WHERE lower(btrim(u.email)) = lower(btrim(NEW.email))
        AND u.auth_user_id = NEW.id
    ) THEN
      RETURN NEW;
    END IF;

    RAISE EXCEPTION
      'No eligible school account matches this email address. Contact the school administrator.';
  END IF;

  UPDATE public.users
  SET auth_user_id = NEW.id
  WHERE id = matched_user_id
    AND auth_user_id IS NULL;

  RETURN NEW;
END;
$function$;
