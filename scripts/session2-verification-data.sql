-- Session 2 verification data for jd schools.
-- Test data only: safe to re-run. It never changes the live current session.
-- Run manually against production after consent.

do $$
declare
  v_school constant uuid := 'ca6bba48-cfe8-47aa-aaa1-8834559a8c58';
  v_admin  constant bigint := 238;
  v_student constant bigint := 72;
  v_pool_student constant bigint := 75;
  v_class  constant bigint := 133;
  v_session bigint;
  v_current bigint;
  v_t1 bigint;
  v_t2 bigint;
  v_t3 bigint;
begin
  select id into v_current
  from public.sessions
  where school_id = v_school and is_current = true
  limit 1;

  insert into public.sessions (name, is_current, is_closed, school_id, upload_open, closed_at, closed_by)
  values ('Session 2', false, true, v_school,
          '{"midterm":false,"test":false,"exam":false}'::jsonb, now(), v_admin)
  on conflict (school_id, name) do update
     set is_current = false,
         is_closed  = true,
         closed_at  = now(),
         closed_by  = v_admin
  returning id into v_session;

  insert into public.terms (session_id, name, is_current, is_closed, results_published,
                            midterm_published, ca_published, school_id, closed_at, closed_by)
  values (v_session, '1st Term', false, true, true, false, false, v_school, now(), v_admin)
  on conflict (session_id, name) do update
     set results_published = true, is_current = false, is_closed = true
  returning id into v_t1;

  insert into public.terms (session_id, name, is_current, is_closed, results_published,
                            midterm_published, ca_published, school_id, closed_at, closed_by)
  values (v_session, '2nd Term', false, true, true, false, false, v_school, now(), v_admin)
  on conflict (session_id, name) do update
     set results_published = true, is_current = false, is_closed = true
  returning id into v_t2;

  -- Deliberately unpublished: grades exist, but a past session must not show them.
  insert into public.terms (session_id, name, is_current, is_closed, results_published,
                            midterm_published, ca_published, school_id, closed_at, closed_by)
  values (v_session, '3rd Term', false, true, false, true, false, v_school, now(), v_admin)
  on conflict (session_id, name) do update
     set results_published = false, midterm_published = true, is_current = false, is_closed = true
  returning id into v_t3;

  insert into public.grades (student_id, subject_id, term_id, midterm_score, ca_score,
                             exam_score, class_id, school_id)
  select v_student, x.subject_id, v_t1, 20, x.ca, x.exam, v_class, v_school
    from (values (205::bigint, 18::numeric, 55::numeric),
                 (343::bigint, 17::numeric, 53::numeric),
                 (342::bigint, 16::numeric, 51::numeric),
                 (345::bigint, 19::numeric, 58::numeric)) as x(subject_id, ca, exam)
  on conflict (student_id, subject_id, term_id) do update
     set midterm_score = excluded.midterm_score,
         ca_score      = excluded.ca_score,
         exam_score    = excluded.exam_score;

  insert into public.grades (student_id, subject_id, term_id, midterm_score, ca_score,
                             exam_score, class_id, school_id)
  select v_student, x.subject_id, v_t2, 19, x.ca, x.exam, v_class, v_school
    from (values (205::bigint, 17::numeric, 52::numeric),
                 (343::bigint, 18::numeric, 54::numeric),
                 (342::bigint, 15::numeric, 50::numeric),
                 (345::bigint, 20::numeric, 56::numeric)) as x(subject_id, ca, exam)
  on conflict (student_id, subject_id, term_id) do update
     set midterm_score = excluded.midterm_score,
         ca_score      = excluded.ca_score,
         exam_score    = excluded.exam_score;

  insert into public.grades (student_id, subject_id, term_id, midterm_score, ca_score,
                             exam_score, class_id, school_id)
  select v_student, x.subject_id, v_t3, 20, x.ca, x.exam, v_class, v_school
    from (values (205::bigint, 16::numeric, 50::numeric),
                 (343::bigint, 17::numeric, 51::numeric),
                 (342::bigint, 14::numeric, 48::numeric),
                 (345::bigint, 18::numeric, 55::numeric)) as x(subject_id, ca, exam)
  on conflict (student_id, subject_id, term_id) do update
     set midterm_score = excluded.midterm_score,
         ca_score      = excluded.ca_score,
         exam_score    = excluded.exam_score;

  insert into public.attendance_weekly (student_id, term_id, week_number, days_present, school_id)
  select v_student, term_id, week_number, days_present, v_school
    from (values (v_t1, 1, 5), (v_t1, 2, 4), (v_t1, 3, 5), (v_t1, 4, 3),
                 (v_t2, 1, 4), (v_t2, 2, 5), (v_t2, 3, 4), (v_t2, 4, 5)) as x(term_id, week_number, days_present)
  on conflict (student_id, term_id, week_number) do update
     set days_present = excluded.days_present;
  -- Admin decision deliberately differs from the student's preference.
  -- Progression must show Science (admin) winning over Arts (student).
  insert into public.path_requests
      (student_id, session_id, requested_stream, admin_stream, decision_source,
       status, target_class_id, requested_by, decided_by, decided_at, school_id, note)
  values
      (v_student, v_session, 'Arts', 'Science', 'admin',
       'approved', 135, null, v_admin, now(), v_school,
       'Session 2 verification: admin choice overrides student preference')
  on conflict (student_id, session_id) do update
      set requested_stream = excluded.requested_stream,
          admin_stream     = excluded.admin_stream,
          decision_source  = excluded.decision_source,
          status           = excluded.status,
          target_class_id  = excluded.target_class_id,
          decided_by       = excluded.decided_by,
          decided_at       = excluded.decided_at,
          note             = excluded.note;

  -- Current-session test row so the Admin Progression pool visibly shows the
  -- student preference and the school decision side by side.
  insert into public.path_requests
      (student_id, session_id, requested_stream, admin_stream, decision_source,
       status, target_class_id, requested_by, decided_by, decided_at, school_id, note)
  values
      (v_pool_student, v_current, 'Arts', 'Science', 'admin',
       'approved', 135, null, v_admin, now(), v_school,
       'Pool verification: admin choice overrides student preference')
  on conflict (student_id, session_id) do update
      set requested_stream = excluded.requested_stream,
          admin_stream     = excluded.admin_stream,
          decision_source  = excluded.decision_source,
          status           = excluded.status,
          target_class_id  = excluded.target_class_id,
          decided_by       = excluded.decided_by,
          decided_at       = excluded.decided_at,
          note             = excluded.note;
end
$$;
