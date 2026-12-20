-- Queue 15/10/5 minute lesson alerts for the asynchronous Web Push sender.
-- Lagos local time is used because the school's configured timezone is Africa/Lagos.
CREATE OR REPLACE FUNCTION public.preclass_push_scan()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_local timestamp without time zone := now() AT TIME ZONE 'Africa/Lagos';
  v_target timestamp without time zone;
  v_day text;
  v_date date;
  v_threshold integer;
  v_window time;
BEGIN
  FOREACH v_threshold IN ARRAY ARRAY[15, 10, 5] LOOP
    v_target := v_local + make_interval(mins => v_threshold);
    v_window := v_target::time;
    v_day := trim(to_char(v_target, 'Day'));
    v_date := v_target::date;

    WITH due AS (
      SELECT tt.id AS timetable_id, tt.school_id,
             coalesce(swap.covering_teacher_id, tt.teacher_id) AS teacher_id,
             subj.name AS subject_name, c.class_name,
             ts.start_time, r.room_name
      FROM public.timetables tt
      JOIN public.terms term ON term.id = tt.term_id AND term.is_current
      JOIN LATERAL (SELECT public.school_feature_flags(tt.school_id) AS features) flags
        ON flags.features ->> 'push' = 'true'
      JOIN public.time_slots ts ON ts.id = tt.time_slot_id
      JOIN public.classes c ON c.id = tt.class_id AND c.school_id = tt.school_id
      JOIN public.subjects subj ON subj.id = tt.subject_id AND subj.school_id = tt.school_id
      LEFT JOIN public.rooms r ON r.id = tt.room_id AND r.school_id = tt.school_id
      LEFT JOIN LATERAL (
        SELECT sw.covering_teacher_id
        FROM public.timetable_swaps sw
        WHERE sw.timetable_id = tt.id AND sw.effective_date = v_date AND sw.status = 'approved'
        ORDER BY sw.decided_at DESC LIMIT 1
      ) swap ON true
      WHERE term.school_id = tt.school_id
        AND ts.day_of_week = v_day
        AND ts.start_time BETWEEN v_window - interval '30 seconds'
                              AND v_window + interval '30 seconds'
        AND coalesce(swap.covering_teacher_id, tt.teacher_id) IS NOT NULL
    ), eligible AS (
      SELECT due.*
      FROM due
      WHERE NOT EXISTS (
        SELECT 1 FROM public.notification_dispatches d
        WHERE d.dispatch_key = 'preclass:' || due.timetable_id || ':' || v_date
          || ':' || v_threshold || ':' || due.teacher_id
      ) AND EXISTS (SELECT 1 FROM public.push_subscriptions ps WHERE ps.user_id = due.teacher_id)
    )
    INSERT INTO public.push_outbox
      (school_id, user_id, subscription_id, endpoint, subscription, priority, payload)
    SELECT e.school_id, e.teacher_id, ps.id, ps.endpoint, ps.subscription, 'high',
      jsonb_build_object(
        'title', 'Class starting soon',
        'body', e.subject_name || ' · ' || e.class_name || ' starts in ' || v_threshold || ' minutes'
          || CASE WHEN e.room_name IS NOT NULL THEN ' in ' || e.room_name ELSE '' END,
        'threshold_minutes', v_threshold,
        'subject', e.subject_name,
        'class', e.class_name,
        'room', coalesce(e.room_name, ''),
        'start_time', e.start_time,
        'url', '/'
      )
    FROM eligible e
    JOIN public.push_subscriptions ps ON ps.user_id = e.teacher_id;

    WITH due AS (
      SELECT DISTINCT tt.id AS timetable_id, coalesce(swap.covering_teacher_id, tt.teacher_id) AS teacher_id
      FROM public.timetables tt
      JOIN public.terms term ON term.id = tt.term_id AND term.is_current AND term.school_id = tt.school_id
      JOIN LATERAL (SELECT public.school_feature_flags(tt.school_id) AS features) flags
        ON flags.features ->> 'push' = 'true'
      JOIN public.time_slots ts ON ts.id = tt.time_slot_id
      LEFT JOIN LATERAL (
        SELECT sw.covering_teacher_id
        FROM public.timetable_swaps sw
        WHERE sw.timetable_id = tt.id AND sw.effective_date = v_date AND sw.status = 'approved'
        ORDER BY sw.decided_at DESC LIMIT 1
      ) swap ON true
      JOIN public.push_subscriptions ps ON ps.user_id = coalesce(swap.covering_teacher_id, tt.teacher_id)
      WHERE ts.day_of_week = v_day
        AND ts.start_time BETWEEN v_window - interval '30 seconds'
                              AND v_window + interval '30 seconds'
    )
    INSERT INTO public.notification_dispatches (dispatch_key, user_id, notification_type)
    SELECT 'preclass:' || due.timetable_id || ':' || v_date || ':' || v_threshold || ':' || due.teacher_id,
           due.teacher_id, 'preclass_push'
    FROM due
    ON CONFLICT (dispatch_key) DO NOTHING;
  END LOOP;
END
$function$;

REVOKE ALL ON FUNCTION public.preclass_push_scan() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.preclass_push_scan() TO service_role;
