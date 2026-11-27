select id, day_of_week, start_time, is_break
  from public.time_slots
 where day_of_week in ('Wednesday','wednesday','Wed','wed')
   and school_id = 'ca6bba48-cfe8-47aa-aaa1-8834559a8c58'
 order by start_time;

select t.id, t.class_id, t.time_slot_id, t.term_id
  from public.timetables t
 where t.school_id = 'ca6bba48-cfe8-47aa-aaa1-8834559a8c58'
   and t.class_id in (133,135)
   and t.term_id = 33
 order by t.class_id, t.time_slot_id;

select student_id, attendance_date, timetable_id, status
  from public.class_period_attendance
 where school_id = 'ca6bba48-cfe8-47aa-aaa1-8834559a8c58'
   and student_id = 72
   and attendance_date = '2026-11-25'
 order by timetable_id;
