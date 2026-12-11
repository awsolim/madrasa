begin;
alter table public.program_cycle_adjustments add column if not exists tuition_change jsonb;
alter table public.program_cycle_adjustments drop constraint if exists program_cycle_adjustments_target_check;
alter table public.program_cycle_adjustments add constraint program_cycle_adjustments_target_check check (target in ('invoice','next','opening','month'));
alter table public.program_cycle_adjustments drop constraint if exists program_cycle_adjustments_kind_check;
alter table public.program_cycle_adjustments add constraint program_cycle_adjustments_kind_check check (kind in ('waiver','external','tuition'));
alter table public.program_cycle_adjustments drop constraint if exists program_cycle_adjustments_status_check;
alter table public.program_cycle_adjustments add constraint program_cycle_adjustments_status_check check (status in ('processing','scheduled','applied','review','cancelled'));
alter table public.program_cycle_adjustments add constraint tuition_change_shape check (
  (kind <> 'tuition' and target <> 'month' and tuition_change is null) or
  (kind='tuition' and target='month' and (jsonb_typeof(tuition_change)='object' and tuition_change->>'month'=month
    and jsonb_typeof(tuition_change->'desiredCents')='number'
    and (tuition_change->>'desiredCents')::numeric between 0 and 1000000
    and (tuition_change->>'desiredCents')::numeric=trunc((tuition_change->>'desiredCents')::numeric)
    and tuition_change->>'fingerprint' is not null) is true)
);

-- Serialize all payment exceptions for one student; never race a tuition credit
-- against an external-payment receipt or a second teacher's confirmation.
create or replace function public.serialize_cycle_adjustments()
returns trigger language plpgsql security invoker set search_path=public,pg_temp as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(new.program_id::text||':'||new.student_profile_id::text,0));
  if new.status in ('processing','review') and exists(select 1 from public.program_cycle_adjustments a
    where a.program_id=new.program_id and a.student_profile_id=new.student_profile_id and a.id<>new.id and a.status in ('processing','review')) then
    raise exception 'Another payment change is being checked. Reopen it before starting another.';
  end if;
  return new;
end $$;
revoke all on function public.serialize_cycle_adjustments() from public,anon,authenticated;
create trigger serialize_cycle_adjustments before insert or update on public.program_cycle_adjustments for each row execute function public.serialize_cycle_adjustments();

create or replace function public.begin_month_tuition_change(p_program_id uuid,p_student_id uuid,p_actor_id uuid,p_change jsonb,p_reason text)
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare result public.program_cycle_adjustments; previous_id text;
begin
  if public.can_manage_program_finances(p_program_id,p_actor_id) is distinct from true then raise exception 'Finance access required.'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_program_id::text||':'||p_student_id::text,0));
  select id::text into previous_id from public.program_cycle_adjustments where program_id=p_program_id and student_profile_id=p_student_id and kind='tuition' and month=p_change->>'month' order by created_at desc,id desc limit 1;
  if previous_id is distinct from p_change->>'previousId' then raise exception 'Tuition changed. Refresh before confirming.'; end if;
  insert into public.program_cycle_adjustments(program_id,student_profile_id,actor_profile_id,target_key,target,kind,month,amount_cents,currency,period_start,period_end,reason,enrollment_request_id,stripe_subscription_id,stripe_account_id,tuition_change)
  values(p_program_id,p_student_id,p_actor_id,'tuition:'||gen_random_uuid()::text,'month','tuition',p_change->>'month',greatest(1,abs((p_change->>'desiredCents')::integer-(p_change->>'tuitionCents')::integer)),
    'cad',(p_change->>'periodStart')::timestamptz,(p_change->>'periodEnd')::timestamptz,p_reason,(p_change->>'requestId')::uuid,p_change->>'subscriptionId',p_change->>'accountId',p_change)
  returning * into result;
  return to_jsonb(result);
end $$;
revoke all on function public.begin_month_tuition_change(uuid,uuid,uuid,jsonb,text) from public,anon,authenticated;
grant execute on function public.begin_month_tuition_change(uuid,uuid,uuid,jsonb,text) to service_role;

create or replace function public.claim_month_tuition_change(p_id uuid)
returns boolean language sql security invoker set search_path=public,pg_temp as $$
  with claimed as (update public.program_cycle_adjustments set status='processing',lease_until=now()+interval '180 seconds'
    where id=p_id and kind='tuition' and status in ('processing','review') and (lease_until is null or lease_until<now()) returning id)
  select exists(select 1 from claimed);
$$;
revoke all on function public.claim_month_tuition_change(uuid) from public,anon,authenticated;
grant execute on function public.claim_month_tuition_change(uuid) to service_role;

-- Pending registrations keep their agreed months even when checkout is delayed.
-- Expire any existing unpaid Checkout in Stripe before calling this operation.
create or replace function public.set_registration_month_tuition(p_request_id uuid,p_actor_id uuid,p_terms_id uuid,p_quote_id text,p_opening jsonb)
returns boolean language plpgsql security invoker set search_path=public,pg_temp as $$
declare r public.enrollment_requests; t public.program_payment_terms;
begin
  select * into r from public.enrollment_requests where id=p_request_id for update;
  select * into t from public.program_payment_terms where id=p_terms_id for update;
  if r.id is null or t.id is null or r.status<>'approved' or r.admission_completed_at is not null or r.payment_terms_id is distinct from t.id or t.enrollment_request_id is distinct from r.id then raise exception 'Registration changed. Refresh before adjusting tuition.'; end if;
  if public.can_manage_program_finances(r.program_id,p_actor_id) is distinct from true then raise exception 'Finance access required.'; end if;
  if t.payment_type<>'monthly' or t.monthly_billing_anchor<>'first_of_month' then raise exception 'Calendar-month tuition required.'; end if;
  if t.opening_checkout_quote->>'id' is distinct from p_quote_id or (t.opening_checkout_quote is not null and t.stripe_checkout_session_id is null and (t.opening_checkout_quote->>'expiresAt')::bigint>extract(epoch from now())) then raise exception 'Checkout changed or is still being prepared. Please try again.'; end if;
  update public.program_payment_terms set opening_tuition=p_opening,opening_checkout_quote=null,stripe_checkout_session_id=null,status='payment_required',updated_at=now() where id=t.id;
  return true;
end $$;
revoke all on function public.set_registration_month_tuition(uuid,uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.set_registration_month_tuition(uuid,uuid,uuid,text,jsonb) to service_role;

create or replace function public.audit_cycle_adjustment()
returns trigger language plpgsql security invoker set search_path=public,pg_temp as $$
begin
  if new.status in ('scheduled','applied','review','cancelled') and (tg_op='INSERT' or old.status is distinct from new.status) then
    insert into public.program_finance_audit_events(program_id,student_profile_id,actor_profile_id,event_type,summary,metadata)
    values(new.program_id,new.student_profile_id,case when new.kind='tuition' and new.status='cancelled' then coalesce((new.tuition_change->>'cancelledBy')::uuid,new.actor_profile_id) else new.actor_profile_id end,
      case when new.kind='tuition' then 'month_tuition_adjusted' when new.target='opening' then 'application_cycle_adjustment' else 'cycle_adjustment' end,
      new.month||': '||case when new.kind='tuition' and new.status='cancelled' then 'unfinished tuition change cancelled; completed credits retained' when new.kind='tuition' then 'tuition set to $'||to_char((new.tuition_change->>'desiredCents')::numeric/100,'FM9999990.00') when new.kind='waiver' then 'single-payment waiver' else 'external payment' end||' — '||new.status||'. '||new.reason,
      jsonb_build_object('adjustmentId',new.id,'amountCents',new.amount_cents,'currency',new.currency,'periodStart',new.period_start,'periodEnd',new.period_end,'enrollmentRequestId',new.enrollment_request_id,'receivedOn',new.received_on,'stripeInvoiceId',new.stripe_invoice_id,'tuitionChange',new.tuition_change));
  end if;
  return new;
end $$;
commit;
