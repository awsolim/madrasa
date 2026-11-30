-- One attempt per invoice in a rolling 24-hour window, including simultaneous
-- staff clicks. An uncertain provider result is never automatically retried.
create table if not exists public.invoice_payment_reminders (
  program_id uuid not null references public.programs(id),
  invoice_id text not null,
  student_profile_id uuid not null references public.profiles(id),
  recipient_profile_id uuid not null references public.profiles(id),
  actor_profile_id uuid not null references public.profiles(id),
  attempt_id uuid not null default gen_random_uuid(),
  attempted_at timestamptz not null default now(),
  sent_at timestamptz,
  status text not null check (status in ('processing', 'sent', 'failed')),
  primary key (program_id, invoice_id)
);
alter table public.invoice_payment_reminders enable row level security;
revoke all on public.invoice_payment_reminders from public, anon, authenticated;
grant all on public.invoice_payment_reminders to service_role;

create or replace function public.claim_invoice_payment_reminder(
  p_program_id uuid, p_invoice_id text, p_student_id uuid, p_recipient_id uuid, p_actor_id uuid
) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare v_attempt uuid;
begin
  if not coalesce(public.can_manage_program_finances(p_program_id, p_actor_id), false) then
    raise exception 'Finance access required.' using errcode = '42501';
  end if;
  insert into public.invoice_payment_reminders(program_id, invoice_id, student_profile_id, recipient_profile_id, actor_profile_id, status)
  values(p_program_id, p_invoice_id, p_student_id, p_recipient_id, p_actor_id, 'processing')
  on conflict (program_id, invoice_id) do update set
    student_profile_id = excluded.student_profile_id, recipient_profile_id = excluded.recipient_profile_id,
    actor_profile_id = excluded.actor_profile_id, attempt_id = gen_random_uuid(),
    attempted_at = now(), sent_at = null, status = 'processing'
  where public.invoice_payment_reminders.attempted_at <= now() - interval '24 hours'
  returning attempt_id into v_attempt;
  return v_attempt;
end;
$$;
revoke all on function public.claim_invoice_payment_reminder(uuid, text, uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.claim_invoice_payment_reminder(uuid, text, uuid, uuid, uuid) to service_role;
