-- ============================================================
--  Repair the Grade 10 Pool
--
--  The pool is a holding class, not a stream. Earlier migrations
--  marked Grade 9 (`checkpoint`) and the Grade 10 track classes
--  (`placement targets`) as `pool`, so the app resolved the wrong
--  class and had no valid target for stream placement.
--
--  This migration:
--    1. normalises the dedicated Grade 10 Pool class,
--    2. returns the checkpoint/track classes to `chain`,
--    3. creates one dedicated pool per school that has Grade 10
--       track classes, without touching custom class names.
-- ============================================================

BEGIN;

-- 1. Make any existing named pool row the real holding class -----
UPDATE public.classes
   SET level         = 'SS',
       year          = 10,
       stream        = NULL,
       selection_mode = 'pool'
 WHERE class_name = 'Grade 10 Pool';

-- 2. Grade 9 is a checkpoint; Grade 10 tracks are destinations ---
UPDATE public.classes
   SET selection_mode = 'chain'
 WHERE selection_mode = 'pool'
   AND (
         year = 9
         OR (year = 10 AND stream IN ('Science', 'Commercial', 'Arts'))
       );

-- 3. Grade 12 leaves school; it is not a source for a promotion ---
UPDATE public.classes
   SET selection_mode = 'graduate',
       next_class_id  = NULL
 WHERE year = 12;

-- 4. One holding class per school --------------------------------
INSERT INTO public.classes (school_id, class_name, level, year, stream, selection_mode)
SELECT DISTINCT c.school_id, 'Grade 10 Pool', 'SS', 10, NULL, 'pool'
  FROM public.classes c
 WHERE c.school_id IS NOT NULL
   AND EXISTS (
         SELECT 1
           FROM public.classes t
          WHERE t.school_id = c.school_id
            AND t.year = 10
            AND t.stream IN ('Science', 'Commercial', 'Arts')
       )
   AND NOT EXISTS (
         SELECT 1
           FROM public.classes p
          WHERE p.school_id = c.school_id
            AND p.class_name = 'Grade 10 Pool'
       );

-- Legacy rows without a school id still get a single pool -------
INSERT INTO public.classes (school_id, class_name, level, year, stream, selection_mode)
SELECT NULL, 'Grade 10 Pool', 'SS', 10, NULL, 'pool'
 WHERE EXISTS (
         SELECT 1
           FROM public.classes t
          WHERE t.school_id IS NULL
            AND t.year = 10
            AND t.stream IN ('Science', 'Commercial', 'Arts')
       )
   AND NOT EXISTS (
         SELECT 1
           FROM public.classes p
          WHERE p.school_id IS NULL
            AND p.class_name = 'Grade 10 Pool'
       );

COMMIT;
