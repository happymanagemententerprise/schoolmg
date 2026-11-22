-- ============================================================
--  Subject choice groups (Year 10-12 "pick 1 of 2/3" electives)
-- ============================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.subject_choice_groups (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  school_id uuid,
  name text NOT NULL,
  min_picks integer NOT NULL DEFAULT 1 CHECK (min_picks >= 1),
  max_picks integer NOT NULL DEFAULT 1 CHECK (max_picks >= min_picks),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.subject_choice_group_items (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  school_id uuid,
  group_id bigint NOT NULL REFERENCES public.subject_choice_groups(id) ON DELETE CASCADE,
  subject_id bigint NOT NULL REFERENCES public.subjects(id) ON DELETE CASCADE,
  UNIQUE (group_id, subject_id)
);

CREATE INDEX IF NOT EXISTS subject_choice_groups_school_idx
  ON public.subject_choice_groups(school_id);
CREATE INDEX IF NOT EXISTS subject_choice_group_items_group_idx
  ON public.subject_choice_group_items(group_id);

ALTER TABLE public.subject_choice_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subject_choice_group_items ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS subject_choice_groups_read ON public.subject_choice_groups;
CREATE POLICY subject_choice_groups_read ON public.subject_choice_groups
  FOR SELECT TO authenticated
  USING (school_id IS NULL OR private.has_school_access(school_id));

DROP POLICY IF EXISTS subject_choice_groups_write ON public.subject_choice_groups;
CREATE POLICY subject_choice_groups_write ON public.subject_choice_groups
  FOR ALL TO authenticated
  USING (is_admin_user() AND (school_id IS NULL OR private.has_school_access(school_id)))
  WITH CHECK (is_admin_user() AND (school_id IS NULL OR private.has_school_access(school_id)));

DROP POLICY IF EXISTS subject_choice_group_items_read ON public.subject_choice_group_items;
CREATE POLICY subject_choice_group_items_read ON public.subject_choice_group_items
  FOR SELECT TO authenticated
  USING (school_id IS NULL OR private.has_school_access(school_id));

DROP POLICY IF EXISTS subject_choice_group_items_write ON public.subject_choice_group_items;
CREATE POLICY subject_choice_group_items_write ON public.subject_choice_group_items
  FOR ALL TO authenticated
  USING (is_admin_user() AND (school_id IS NULL OR private.has_school_access(school_id)))
  WITH CHECK (is_admin_user() AND (school_id IS NULL OR private.has_school_access(school_id)));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.subject_choice_groups TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.subject_choice_group_items TO authenticated;

COMMIT;
