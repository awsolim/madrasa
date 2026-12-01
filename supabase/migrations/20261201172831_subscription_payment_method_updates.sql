-- Serializes saved-method changes and rejects obsolete Checkout completions.
-- No subscriptions or payment amounts are changed by this migration.
create table if not exists public.subscription_payment_method_updates (
  subscription_id uuid primary key references public.program_subscriptions(id),
  operation_id uuid not null default gen_random_uuid(),
  actor_profile_id uuid not null references public.profiles(id),
  checkout_session_id text,
  status text not null default 'pending' check (status in ('pending','processing','completed')),
  lease_until timestamptz,
  requested_at timestamptz not null default now(),
  completed_at timestamptz
);
alter table public.subscription_payment_method_updates enable row level security;
revoke all on public.subscription_payment_method_updates from public, anon, authenticated;
grant all on public.subscription_payment_method_updates to service_role;

create or replace function public.begin_subscription_payment_method_update(p_subscription_id uuid, p_actor_id uuid)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare v_id uuid;
begin
  insert into public.subscription_payment_method_updates(subscription_id,actor_profile_id)
  values(p_subscription_id,p_actor_id)
  on conflict(subscription_id) do update set operation_id=gen_random_uuid(), actor_profile_id=p_actor_id,
    checkout_session_id=null,status='pending',lease_until=null,requested_at=now(),completed_at=null
  where subscription_payment_method_updates.status <> 'processing' or subscription_payment_method_updates.lease_until < now()
  returning operation_id into v_id;
  return v_id;
end;
$$;
create or replace function public.claim_subscription_payment_method_update(p_subscription_id uuid,p_operation_id uuid,p_session_id text)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
begin
  update public.subscription_payment_method_updates set status='processing',lease_until=now()+interval '90 seconds'
  where subscription_id=p_subscription_id and operation_id=p_operation_id and checkout_session_id=p_session_id
    and (status='pending' or (status='processing' and lease_until<now()));
  return found;
end;
$$;
revoke all on function public.begin_subscription_payment_method_update(uuid,uuid) from public,anon,authenticated;
revoke all on function public.claim_subscription_payment_method_update(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.begin_subscription_payment_method_update(uuid,uuid) to service_role;
grant execute on function public.claim_subscription_payment_method_update(uuid,uuid,text) to service_role;
