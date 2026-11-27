select schemaname, tablename, policyname, cmd, roles::text, qual, with_check
  from pg_policies
 where tablename in ('subject_selections', 'path_requests', 'student_transfers')
 order by tablename, policyname;
