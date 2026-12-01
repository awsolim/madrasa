-- Shared cooldown for enrollment-completion reminders sent from Applications
-- or Finances. No enrollment or billing status is changed here.
create table if not exists public.enrollment_completion_reminders (
  request_id uuid primary key references public.enrollment_requests(id),
  program_id uuid not null references public.programs(id),
  recipient_profile_id uuid not null references public.profiles(id),
  actor_profile_id uuid not null references public.profiles(id),
  attempt_id uuid not null default gen_random_uuid(),
  attempted_at timestamptz not null default now(),
  sent_at timestamptz,
  status text not null check (status in ('processing','sent','failed'))
);
alter table public.enrollment_completion_reminders enable row level security;
revoke all on public.enrollment_completion_reminders from public,anon,authenticated;
grant all on public.enrollment_completion_reminders to service_role;
create or replace function public.claim_enrollment_completion_reminder(p_request_id uuid,p_recipient_id uuid,p_actor_id uuid)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare v_program uuid; v_attempt uuid;
begin
  select program_id into v_program from public.enrollment_requests where id=p_request_id
    and status='approved' and admission_completed_at is null and not coalesce(payment_bypassed,false)
    and coalesce(parent_profile_id,student_profile_id)=p_recipient_id;
  if v_program is null then return null; end if;
  if not (coalesce(public.can_manage_program_finances(v_program,p_actor_id),false)
    or coalesce(public.can_decide_program_applications(v_program,p_actor_id),false)) then
    raise exception 'Application or finance access required.' using errcode='42501';
  end if;
  insert into public.enrollment_completion_reminders(request_id,program_id,recipient_profile_id,actor_profile_id,status)
  values(p_request_id,v_program,p_recipient_id,p_actor_id,'processing')
  on conflict(request_id) do update set recipient_profile_id=p_recipient_id,actor_profile_id=p_actor_id,
    attempt_id=gen_random_uuid(),attempted_at=now(),sent_at=null,status='processing'
  where enrollment_completion_reminders.attempted_at <= now()-interval '24 hours'
  returning attempt_id into v_attempt;
  return v_attempt;
end;
$$;
revoke all on function public.claim_enrollment_completion_reminder(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.claim_enrollment_completion_reminder(uuid,uuid,uuid) to service_role;
