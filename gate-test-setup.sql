-- Temporary live gate test setup for jd schools.
-- Enables campus_gate and links a test parent with the supplied phone number.
update public.schools
   set enabled_features = enabled_features || '{"campus_gate": true}'::jsonb
 where id = 'ca6bba48-cfe8-47aa-aaa1-8834559a8c58';

with new_parent as (
  insert into public.users (name, email, role, phone, school_id, initials, is_mentor, custom_features)
  select 'Gate Test Parent', 'live.gate.parent@happy.edu', 'parent', '09073447582',
         'ca6bba48-cfe8-47aa-aaa1-8834559a8c58', 'GT', false, '{}'::jsonb
   where not exists (select 1 from public.users where email = 'live.gate.parent@happy.edu')
  returning id, school_id
), new_membership as (
  insert into public.school_memberships (user_id, school_id, role, is_active)
  select new_parent.id, new_parent.school_id, 'parent', true
    from new_parent
   where not exists (select 1 from public.school_memberships sm
                      where sm.user_id = new_parent.id and sm.school_id = new_parent.school_id)
)
insert into public.parent_students (parent_id, student_id, school_id)
select new_parent.id, 72, new_parent.school_id
  from new_parent
 where not exists (select 1 from public.parent_students ps
                    where ps.parent_id = new_parent.id and ps.student_id = 72);

select id, name, email, role, phone
  from public.users
 where email = 'live.gate.parent@happy.edu';
