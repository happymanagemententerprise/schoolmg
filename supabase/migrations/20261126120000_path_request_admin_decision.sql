-- Separate a student's stream preference from the school's final decision.
--
-- path_requests.requested_stream used to be overwritten when an admin placed a
-- student. That lost the student's original pick. The new admin_stream column
-- keeps the admin choice, and the effective path is admin_stream when present.
-- A security-definer RPC lets students update only their own preference field
-- without granting them blanket UPDATE access to the whole request row.

alter table public.path_requests
  add column if not exists admin_stream text,
  add column if not exists decision_source text not null default 'student';

alter table public.path_requests
  drop constraint if exists path_requests_admin_stream_check;
alter table public.path_requests
  add constraint path_requests_admin_stream_check
  check (admin_stream is null or admin_stream in ('Science', 'Commercial', 'Arts'));

alter table public.path_requests
  drop constraint if exists path_requests_decision_source_check;
alter table public.path_requests
  add constraint path_requests_decision_source_check
  check (decision_source in ('student', 'admin'));

-- Existing approved decisions were stored in requested_stream. Preserve them
-- as admin decisions; the historical preference is no longer recoverable.
update public.path_requests
   set admin_stream    = requested_stream,
       decision_source = 'admin'
 where status = 'approved'
   and admin_stream is null;

create index if not exists path_requests_admin_stream_idx
  on public.path_requests (session_id, admin_stream);

create or replace function public.submit_path_preference(
  p_stream text,
  p_note   text default ''
)
returns public.path_requests
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_student_id bigint := public.current_student_id();
  v_school_id  uuid;
  v_session_id bigint;
  v_row        public.path_requests;
begin
  if v_student_id is null then
    raise exception 'Only a linked student can save a path preference.';
  end if;
  if p_stream is null or p_stream not in ('Science', 'Commercial', 'Arts') then
    raise exception 'Choose Science, Commercial or Arts.';
  end if;

  select school_id into v_school_id
    from public.students
   where id = v_student_id;

  select id into v_session_id
    from public.sessions
   where school_id = v_school_id
     and is_current = true
   order by id desc
   limit 1;

  if v_session_id is null then
    raise exception 'No active session is configured for this school.';
  end if;

  insert into public.path_requests (
    student_id, session_id, school_id, requested_stream, status,
    requested_by, note, created_at, decision_source
  ) values (
    v_student_id, v_session_id, v_school_id, p_stream, 'pending',
    public.public_user_id(), coalesce(p_note, ''), now(), 'student'
  )
  on conflict (student_id, session_id) do update
     set requested_stream = excluded.requested_stream,
         note             = excluded.note,
         requested_by     = excluded.requested_by,
         -- An admin decision is never overwritten by a later student pick.
         status           = case
                              when path_requests.admin_stream is null then 'pending'
                              else path_requests.status
                            end
  returning * into v_row;

  return v_row;
end;
$function$;

revoke all on function public.submit_path_preference(text, text) from public, anon;
grant execute on function public.submit_path_preference(text, text) to authenticated;
