-- Temporary data for the live pickup-attendance SMS test.
-- Seven Wednesday periods for Grade 8A; five attended and two missed for Live Test One.

insert into public.time_slots (id, school_id, day_of_week, start_time, end_time, is_break, label)
overriding system value
values
  (9001, 'ca6bba48-cfe8-47aa-aaa1-8834559a8c58', 'Wednesday', '08:00', '08:40', false, 'P1'),
  (9002, 'ca6bba48-cfe8-47aa-aaa1-8834559a8c58', 'Wednesday', '08:45', '09:25', false, 'P2'),
  (9003, 'ca6bba48-cfe8-47aa-aaa1-8834559a8c58', 'Wednesday', '09:30', '10:10', false, 'P3'),
  (9004, 'ca6bba48-cfe8-47aa-aaa1-8834559a8c58', 'Wednesday', '10:20', '11:00', false, 'P4'),
  (9005, 'ca6bba48-cfe8-47aa-aaa1-8834559a8c58', 'Wednesday', '11:05', '11:45', false, 'P5'),
  (9006, 'ca6bba48-cfe8-47aa-aaa1-8834559a8c58', 'Wednesday', '11:50', '12:30', false, 'P6'),
  (9007, 'ca6bba48-cfe8-47aa-aaa1-8834559a8c58', 'Wednesday', '12:35', '13:15', false, 'P7')
on conflict (id) do nothing;

insert into public.timetables (id, school_id, term_id, class_id, subject_id, time_slot_id)
overriding system value
select ts.id, ts.school_id, 33, 133, 205, ts.id
  from public.time_slots ts
 where ts.id between 9001 and 9007
on conflict (id) do nothing;

insert into public.class_period_attendance (id, school_id, student_id, timetable_id, attendance_date, status, recorded_by)
overriding system value
values
  (9001, 'ca6bba48-cfe8-47aa-aaa1-8834559a8c58', 72, 9001, '2026-11-25', 'present', 238),
  (9002, 'ca6bba48-cfe8-47aa-aaa1-8834559a8c58', 72, 9002, '2026-11-25', 'present', 238),
  (9003, 'ca6bba48-cfe8-47aa-aaa1-8834559a8c58', 72, 9003, '2026-11-25', 'late', 238),
  (9004, 'ca6bba48-cfe8-47aa-aaa1-8834559a8c58', 72, 9004, '2026-11-25', 'present', 238),
  (9005, 'ca6bba48-cfe8-47aa-aaa1-8834559a8c58', 72, 9005, '2026-11-25', 'present', 238),
  (9006, 'ca6bba48-cfe8-47aa-aaa1-8834559a8c58', 72, 9006, '2026-11-25', 'absent', 238),
  (9007, 'ca6bba48-cfe8-47aa-aaa1-8834559a8c58', 72, 9007, '2026-11-25', 'absent', 238)
on conflict (id) do nothing;

select
  count(*) as total_classes,
  count(*) filter (where status in ('present', 'late')) as attended
  from public.class_period_attendance
 where school_id = 'ca6bba48-cfe8-47aa-aaa1-8834559a8c58'
   and student_id = 72
   and attendance_date = '2026-11-25';
