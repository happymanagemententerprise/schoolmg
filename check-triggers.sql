select tgname, tgtype, tgenabled, pg_get_triggerdef(oid) as definition
  from pg_trigger
 where tgrelid = 'public.subject_selections'::regclass
   and not tgisinternal
 order by tgname;
