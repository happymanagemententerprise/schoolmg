-- Give every school a stable hostname slug and expose only public branding
-- needed to render the sign-in screen on its school subdomain.
BEGIN;

ALTER TABLE public.schools ADD COLUMN IF NOT EXISTS slug text;

-- Existing schools receive deterministic, collision-resistant slugs.
WITH prepared AS (
  SELECT id,
         coalesce(nullif(trim(both '-' from regexp_replace(lower(name), '[^a-z0-9]+', '-', 'g')), ''), 'school') AS base,
         count(*) OVER (PARTITION BY coalesce(nullif(trim(both '-' from regexp_replace(lower(name), '[^a-z0-9]+', '-', 'g')), ''), 'school')) AS name_count
  FROM public.schools WHERE slug IS NULL OR btrim(slug) = ''
)
UPDATE public.schools s
SET slug = CASE WHEN prepared.name_count = 1 THEN left(prepared.base, 63)
                ELSE left(prepared.base, 54) || '-' || left(replace(s.id::text, '-', ''), 8) END
FROM prepared WHERE s.id = prepared.id;

CREATE UNIQUE INDEX IF NOT EXISTS schools_slug_key ON public.schools (slug);
ALTER TABLE public.schools ALTER COLUMN slug SET NOT NULL;
ALTER TABLE public.schools DROP CONSTRAINT IF EXISTS schools_slug_format_check;
ALTER TABLE public.schools ADD CONSTRAINT schools_slug_format_check
  CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$') NOT VALID;
ALTER TABLE public.schools VALIDATE CONSTRAINT schools_slug_format_check;

CREATE OR REPLACE FUNCTION public.assign_school_slug()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $function$
DECLARE
  v_base text;
  v_slug text;
BEGIN
  IF NEW.slug IS NOT NULL AND btrim(NEW.slug) <> '' THEN
    NEW.slug := lower(trim(both '-' from regexp_replace(btrim(NEW.slug), '[^a-zA-Z0-9]+', '-', 'g')));
    RETURN NEW;
  END IF;
  v_base := coalesce(nullif(trim(both '-' from regexp_replace(lower(NEW.name), '[^a-z0-9]+', '-', 'g')), ''), 'school');
  v_slug := left(v_base, 63);
  IF EXISTS (SELECT 1 FROM public.schools s WHERE s.slug = v_slug AND s.id <> NEW.id) THEN
    v_slug := left(v_base, 54) || '-' || left(replace(NEW.id::text, '-', ''), 8);
  END IF;
  NEW.slug := v_slug;
  RETURN NEW;
END
$function$;
DROP TRIGGER IF EXISTS schools_assign_slug ON public.schools;
CREATE TRIGGER schools_assign_slug BEFORE INSERT OR UPDATE OF name ON public.schools
FOR EACH ROW EXECUTE FUNCTION public.assign_school_slug();

CREATE OR REPLACE FUNCTION public.public_school_brand_by_slug(p_slug text)
RETURNS TABLE (name text, logo_url text, primary_color text, additional_colors jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $function$
  SELECT s.name, s.logo_url, s.primary_color, to_jsonb(s.additional_colors)
  FROM public.schools s
  WHERE s.slug = lower(btrim(p_slug)) AND s.status = 'active'
  LIMIT 1
$function$;
REVOKE ALL ON FUNCTION public.public_school_brand_by_slug(text) FROM PUBLIC, authenticated;
GRANT EXECUTE ON FUNCTION public.public_school_brand_by_slug(text) TO anon;

COMMIT;
