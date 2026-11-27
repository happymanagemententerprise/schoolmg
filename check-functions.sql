select proname, pg_get_functiondef(oid) as definition
  from pg_proc
 where proname in ('has_school_access','is_admin_user','current_student_id')
 order by proname;
