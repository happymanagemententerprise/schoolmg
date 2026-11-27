BEGIN;

-- Public branding stays in tenant-assets. Student photos and gate thumbprints
-- move to a private bucket and are exposed only through short-lived signed URLs
-- minted by the school-scoped campus API.
INSERT INTO storage.buckets (id, name, public)
VALUES ('tenant-private', 'tenant-private', false)
ON CONFLICT (id) DO UPDATE SET public = false;

-- The public bucket is now logo-only. Keep the existing tenant path check and
-- additionally constrain the filename so private media cannot be uploaded into
-- a world-readable bucket.
DROP POLICY IF EXISTS tenant_assets_read ON storage.objects;
CREATE POLICY tenant_assets_read ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'tenant-assets'
    AND (storage.filename(objects.name)) ~ '^logo\.(png|jpg|jpeg|webp|svg)$'
    AND EXISTS (
      SELECT 1
      FROM (SELECT storage.foldername(objects.name) AS parts) p
      JOIN public.schools s
        ON s.id::text = CASE WHEN p.parts[1] = 'schools' THEN p.parts[2] ELSE p.parts[1] END
      WHERE private.has_school_access(s.id)
    )
  );

DROP POLICY IF EXISTS tenant_assets_write_own ON storage.objects;
CREATE POLICY tenant_assets_write_own ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'tenant-assets'
    AND (storage.filename(objects.name)) ~ '^logo\.(png|jpg|jpeg|webp|svg)$'
    AND EXISTS (
      SELECT 1
      FROM (SELECT storage.foldername(objects.name) AS parts) p
      JOIN public.schools s
        ON s.id::text = CASE WHEN p.parts[1] = 'schools' THEN p.parts[2] ELSE p.parts[1] END
      WHERE private.has_school_access(s.id)
    )
  );

-- Authenticated users may list objects in their own school prefix so the app
-- can resolve media, but uploads/removals stay server-side via the service role.
DROP POLICY IF EXISTS tenant_private_read ON storage.objects;
CREATE POLICY tenant_private_read ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'tenant-private'
    AND EXISTS (
      SELECT 1
      FROM (SELECT storage.foldername(objects.name) AS parts) p
      JOIN public.schools s
        ON s.id::text = CASE WHEN p.parts[1] = 'schools' THEN p.parts[2] ELSE p.parts[1] END
      WHERE private.has_school_access(s.id)
    )
  );

ALTER TABLE public.students ADD COLUMN IF NOT EXISTS photo_path text;
ALTER TABLE public.gate_events ADD COLUMN IF NOT EXISTS thumbprint_path text;

-- Keep the legacy URL columns for rollback, but backfill deterministic object
-- paths from them. Existing objects are copied by scripts/migrate-private-media.mjs.
UPDATE public.students
   SET photo_path = substring(photo_url from '/object/public/tenant-assets/(.+)$')
 WHERE photo_path IS NULL
   AND photo_url LIKE '%/object/public/tenant-assets/%';

UPDATE public.gate_events
   SET thumbprint_path = substring(thumbprint_url from '/object/public/tenant-assets/(.+)$')
 WHERE thumbprint_path IS NULL
   AND thumbprint_url LIKE '%/object/public/tenant-assets/%';

COMMENT ON COLUMN public.students.photo_path IS
  'Private tenant-private object path for the student portrait; expose only via a short-lived signed URL.';
COMMENT ON COLUMN public.gate_events.thumbprint_path IS
  'Private tenant-private object path for a gate thumbprint; expose only via a short-lived signed URL.';
COMMENT ON COLUMN public.students.photo_url IS
  'Legacy public URL. Prefer photo_path and a signed URL for new records.';
COMMENT ON COLUMN public.gate_events.thumbprint_url IS
  'Legacy public URL or a short-lived signed URL. Prefer thumbprint_path for new records.';

COMMIT;
