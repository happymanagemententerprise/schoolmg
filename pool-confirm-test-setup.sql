-- Put the existing test student back into the Grade 10 Pool for the confirmation test.
update public.students
   set class_id = 134,
       status = 'active',
       status_reason = null
 where id = 74;

select id, class_id, status, status_reason
  from public.students
 where id = 74;
