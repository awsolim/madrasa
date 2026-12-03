-- One billing exception, never a replacement for the student's ongoing terms.
create table if not exists public.program_cycle_adjustments (
  id uuid primary key default gen_random_uuid(),
  program_id uuid not null references public.programs(id),
  student_profile_id uuid not null references public.profiles(id),
  actor_profile_id uuid not null references public.profiles(id),
  target_key text not null,
  target text not null check (target in ('invoice', 'next', 'opening')),
  kind text not null check (kind in ('waiver', 'external')),
  month text not null check (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  amount_cents integer not null check (amount_cents > 0),
  currency text not null,
  period_start timestamptz not null,
  period_end timestamptz not null check (period_end > period_start),
  reason text not null check (length(trim(reason)) between 3 and 500),
  received_on date,
  enrollment_request_id uuid references public.enrollment_requests(id),
  stripe_subscription_id text,
  stripe_account_id text,
  stripe_invoice_id text,
  provider_ref text,
  status text not null default 'processing' check (status in ('processing', 'scheduled', 'applied', 'review')),
  lease_until timestamptz,
  created_at timestamptz not null default now(),
  applied_at timestamptz,
  unique (program_id, student_profile_id, target_key),
  check (kind <> 'external' or received_on is not null),
  check (target <> 'next' or kind = 'waiver')
);
create unique index if not exists cycle_adjustments_invoice_unique
  on public.program_cycle_adjustments(coalesce(stripe_account_id, ''), stripe_invoice_id)
  where stripe_invoice_id is not null;
create index if not exists cycle_adjustments_subscription_idx
  on public.program_cycle_adjustments(stripe_subscription_id, status);
alter table public.program_cycle_adjustments enable row level security;
revoke all on public.program_cycle_adjustments from public, anon, authenticated;
grant select, insert, update on public.program_cycle_adjustments to service_role;

-- A short exclusive lease prevents simultaneous confirmations. Provider writes
-- also use stable per-operation idempotency keys; an uncertain result is retained.
create or replace function public.claim_cycle_adjustment(p_id uuid)
returns boolean language sql security invoker set search_path = public, pg_temp as $$
  with claimed as (
    update public.program_cycle_adjustments set lease_until = now() + interval '60 seconds'
    where id = p_id and status = 'processing' and (lease_until is null or lease_until < now())
    returning id
  ) select exists(select 1 from claimed);
$$;
revoke all on function public.claim_cycle_adjustment(uuid) from public, anon, authenticated;
grant execute on function public.claim_cycle_adjustment(uuid) to service_role;

create or replace function public.audit_cycle_adjustment()
returns trigger language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  if new.status in ('scheduled','applied','review') and (tg_op = 'INSERT' or old.status is distinct from new.status) then
    insert into public.program_finance_audit_events(program_id, student_profile_id, actor_profile_id, event_type, summary, metadata)
    values(new.program_id, new.student_profile_id, new.actor_profile_id,
      case when new.target = 'opening' then 'application_cycle_adjustment' else 'cycle_adjustment' end,
      new.month || ': ' || case when new.kind = 'waiver' then 'single-payment waiver' else 'external payment' end || ' — ' || new.status || '. ' || new.reason,
      jsonb_build_object('adjustmentId',new.id,'amountCents',new.amount_cents,'amountBasis',case when new.target = 'opening' then 'approved_monthly_rate' else 'payment_amount' end,'currency',new.currency,
        'periodStart',new.period_start,'periodEnd',new.period_end,'enrollmentRequestId',new.enrollment_request_id,
        'receivedOn',new.received_on,'stripeInvoiceId',new.stripe_invoice_id));
  end if;
  return new;
end;
$$;
revoke all on function public.audit_cycle_adjustment() from public, anon, authenticated;
drop trigger if exists audit_cycle_adjustment on public.program_cycle_adjustments;
create trigger audit_cycle_adjustment after insert or update on public.program_cycle_adjustments
for each row execute function public.audit_cycle_adjustment();
