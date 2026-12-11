begin;
alter table public.program_payment_terms add column if not exists opening_tuition jsonb;
alter table public.program_payment_terms add column if not exists opening_checkout_quote jsonb;
alter table public.program_payment_terms add constraint program_payment_terms_opening_tuition_check check (
  opening_tuition is null or (
    payment_type = 'monthly' and monthly_billing_anchor = 'first_of_month'
    and jsonb_typeof(opening_tuition) = 'object'
    and opening_tuition->>'month' ~ '^2[01][0-9]{2}-(0[1-9]|1[0-2])$'
    and opening_tuition->>'settlement' in ('due','waiver','external')
    and jsonb_typeof(opening_tuition->'amountCents') = 'number'
    and (opening_tuition->>'amountCents')::numeric between 0 and 1000000
    and (opening_tuition->>'amountCents')::numeric = trunc((opening_tuition->>'amountCents')::numeric)
    and (opening_tuition->>'settlement' <> 'due' or (opening_tuition->>'amountCents')::numeric >= 50)
  ) is true
);

-- Service-only: HTTP routes verify the actor before calling. Approval and terms
-- must commit together, so a failed terms write cannot leave a partial approval.
create or replace function public.save_application_payment_terms(p_terms jsonb, p_mode text, p_expected_terms_id uuid)
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare r public.enrollment_requests; t public.program_payment_terms; previous public.program_payment_terms;
begin
  select * into r from public.enrollment_requests where id=(p_terms->>'enrollment_request_id')::uuid for update;
  if r.id is null or r.admission_completed_at is not null then raise exception 'Registration changed. Refresh the application.'; end if;
  if r.payment_terms_id is distinct from p_expected_terms_id then raise exception 'Payment terms changed. Refresh the application.'; end if;
  if p_mode is null or p_mode not in ('approval','pricing','compatibility') then raise exception 'Invalid decision.'; end if;
  if p_mode='approval' then
    if r.status not in ('pending','waitlisted') then raise exception 'This application has already been reviewed.'; end if;
  elsif r.status <> 'approved' then raise exception 'This application is not approved.';
  end if;
  if p_mode<>'compatibility' and public.can_decide_program_applications(r.program_id,(p_terms->>'approved_by')::uuid) is distinct from true then raise exception 'Application decision access required.'; end if;
  if p_mode='compatibility' and p_terms->'opening_tuition' is not null and p_terms->'opening_tuition'<>'null'::jsonb then raise exception 'Opening tuition requires a director decision.'; end if;
  if (p_terms->>'program_id')::uuid is distinct from r.program_id or (p_terms->>'mosque_id')::uuid is distinct from r.mosque_id or (p_terms->>'student_profile_id')::uuid is distinct from r.student_profile_id or (p_terms->>'parent_profile_id')::uuid is distinct from r.parent_profile_id then raise exception 'Application ownership changed.'; end if;
  if r.payment_terms_id is not null then
    select * into previous from public.program_payment_terms where id=r.payment_terms_id for update;
    if previous.opening_checkout_quote->>'id' is distinct from p_terms->>'expected_opening_quote_id' then raise exception 'Checkout changed. Refresh the application before changing approval.'; end if;
    if previous.opening_checkout_quote is not null and previous.stripe_checkout_session_id is null and (previous.opening_checkout_quote->>'expiresAt')::bigint>extract(epoch from now()) then
      raise exception 'Checkout is still being prepared. Finish or close that checkout before changing approval.';
    end if;
  end if;
  update public.program_payment_terms set status='superseded',updated_at=now() where enrollment_request_id=r.id and status not in ('superseded','cancelled','ended');
  t := jsonb_populate_record(null::public.program_payment_terms,p_terms||jsonb_build_object('id',gen_random_uuid(),'created_at',now(),'updated_at',now()));
  insert into public.program_payment_terms select (t).*;
  update public.enrollment_requests set payment_terms_id=t.id,
    payment_type=case when t.payment_type in ('annual','pay_in_full') then 'annual' else 'monthly' end,
    approved_price_monthly_cents=case when t.payment_type in ('monthly','waived') then t.amount_cents else null end,
    approved_price_annual_cents=case when t.payment_type in ('annual','pay_in_full','waived') then t.amount_cents else null end,
    payment_bypassed=t.payment_type in ('free','waived'), payment_bypass_external=coalesce((p_terms->>'legacy_external')::boolean,false),
    status=case when p_mode='approval' then 'approved' else status end,
    reviewed_by=case when p_mode='approval' then t.approved_by else reviewed_by end,
    reviewed_at=case when p_mode='approval' then now() else reviewed_at end,
    review_note=case when p_mode='approval' then t.internal_note else review_note end,
    decision_note=coalesce(t.internal_note,decision_note),teacher_dismissed_at=null
  where id=r.id;
  return to_jsonb(t);
end $$;
revoke all on function public.save_application_payment_terms(jsonb,text,uuid) from public,anon,authenticated;
grant execute on function public.save_application_payment_terms(jsonb,text,uuid) to service_role;

create or replace function public.claim_opening_checkout(p_terms_id uuid,p_previous_quote_id text,p_quote jsonb,p_replace_existing boolean default false)
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare t public.program_payment_terms; r public.enrollment_requests;
begin
  select * into t from public.program_payment_terms where id=p_terms_id;
  select * into r from public.enrollment_requests where id=t.enrollment_request_id for update;
  select * into t from public.program_payment_terms where id=p_terms_id for update;
  if r.id is null or t.id is null or r.status<>'approved' or r.admission_completed_at is not null or r.payment_terms_id is distinct from t.id or t.status not in ('payment_required','checkout_pending') then raise exception 'Registration changed. Refresh and try again.'; end if;
  if t.opening_checkout_quote->>'fingerprint'=p_quote->>'fingerprint' and (t.opening_checkout_quote->>'expiresAt')::bigint>extract(epoch from now())+1800
    and (not p_replace_existing or t.opening_checkout_quote->>'id' is distinct from p_previous_quote_id) then return t.opening_checkout_quote; end if;
  if t.opening_checkout_quote->>'id' is distinct from p_previous_quote_id then raise exception 'Checkout changed. Please try again.'; end if;
  update public.program_payment_terms set opening_checkout_quote=p_quote,stripe_checkout_session_id=null,updated_at=now() where id=t.id;
  return p_quote;
end $$;
revoke all on function public.claim_opening_checkout(uuid,text,jsonb,boolean) from public,anon,authenticated;
grant execute on function public.claim_opening_checkout(uuid,text,jsonb,boolean) to service_role;

create or replace function public.record_opening_checkout(p_terms_id uuid,p_quote_id text,p_session_id text,p_price_id text,p_subscription jsonb)
returns boolean language plpgsql security invoker set search_path=public,pg_temp as $$
declare t public.program_payment_terms; r public.enrollment_requests;
begin
  select * into t from public.program_payment_terms where id=p_terms_id;
  select * into r from public.enrollment_requests where id=t.enrollment_request_id for update;
  select * into t from public.program_payment_terms where id=p_terms_id for update;
  if r.id is null or t.id is null or r.status<>'approved' or r.admission_completed_at is not null or r.payment_terms_id is distinct from t.id
    or t.status not in ('payment_required','checkout_pending') or t.opening_checkout_quote->>'id' is distinct from p_quote_id then raise exception 'Registration changed. This checkout is no longer available.'; end if;
  if exists(select 1 from public.program_subscriptions where program_id=t.program_id and student_profile_id=t.student_profile_id and status in ('active','trialing','past_due','unpaid','paused')) then raise exception 'A subscription already exists.'; end if;
  insert into public.program_subscriptions(mosque_id,program_id,student_profile_id,parent_profile_id,enrollment_request_id,payment_terms_id,
    stripe_account_id,stripe_checkout_session_id,stripe_price_id,payment_type,amount_cents,billing_months,currency,status,updated_at)
  values(t.mosque_id,t.program_id,t.student_profile_id,t.parent_profile_id,r.id,t.id,p_subscription->>'stripe_account_id',p_session_id,p_price_id,'monthly',t.amount_cents,t.billing_months,t.currency,'checkout_started',now())
  on conflict(program_id,student_profile_id) do update set
    parent_profile_id=excluded.parent_profile_id,enrollment_request_id=r.id,payment_terms_id=t.id,stripe_account_id=excluded.stripe_account_id,
    stripe_checkout_session_id=p_session_id,stripe_price_id=p_price_id,status='checkout_started',amount_cents=t.amount_cents,billing_months=t.billing_months,
    stripe_subscription_id=null,stripe_customer_id=null,stripe_subscription_schedule_id=null,current_period_start=null,current_period_end=null,
    cancel_at_period_end=false,payment_paused=false,payment_paused_until=null,payment_waived=false,payment_waived_reason=null,payment_waived_at=null,ended_at=null,updated_at=now();
  update public.program_payment_terms set status='checkout_pending',stripe_checkout_session_id=p_session_id,updated_at=now() where id=t.id;
  return true;
end $$;
revoke all on function public.record_opening_checkout(uuid,text,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.record_opening_checkout(uuid,text,text,text,jsonb) to service_role;

-- Stop checkout and the application together. A checkout claimed concurrently
-- must be reviewed/expired before an approval can be undone.
create or replace function public.cancel_application_registration(p_request_id uuid,p_actor_id uuid,p_family boolean,p_expected_terms_id uuid,p_expected_quote_id text,p_reason text default null)
returns boolean language plpgsql security invoker set search_path=public,pg_temp as $$
declare r public.enrollment_requests; t public.program_payment_terms;
begin
  select * into r from public.enrollment_requests where id=p_request_id for update;
  if r.id is null or r.status<>'approved' or r.admission_completed_at is not null or r.payment_terms_id is distinct from p_expected_terms_id then raise exception 'Registration changed. Refresh and try again.'; end if;
  if p_actor_id is null or p_family is null then raise exception 'Access required.'; end if;
  if p_family then
    if p_actor_id is distinct from r.student_profile_id and p_actor_id is distinct from r.parent_profile_id then raise exception 'Family access required.'; end if;
  elsif public.can_decide_program_applications(r.program_id,p_actor_id) is distinct from true then raise exception 'Application decision access required.';
  end if;
  select * into t from public.program_payment_terms where id=r.payment_terms_id for update;
  if t.opening_checkout_quote->>'id' is distinct from p_expected_quote_id then raise exception 'Checkout changed. Refresh and try again.'; end if;
  if t.opening_checkout_quote is not null and t.stripe_checkout_session_id is null and (t.opening_checkout_quote->>'expiresAt')::bigint>extract(epoch from now()) then raise exception 'Checkout is still being prepared. Try again shortly.'; end if;
  update public.program_payment_terms set status='cancelled',updated_at=now() where enrollment_request_id=r.id and status not in ('superseded','cancelled','ended');
  update public.enrollment_requests set status=case when p_family then 'cancelled' else 'pending' end,
    payment_terms_id=null,payment_bypassed=false,payment_bypass_external=false,approved_price_monthly_cents=null,approved_price_annual_cents=null,
    decision_note=case when p_family then coalesce(p_reason,'Cancelled by family.') else decision_note end,
    student_dismissed_at=case when p_family then now() else student_dismissed_at end
  where id=r.id;
  return true;
end $$;
revoke all on function public.cancel_application_registration(uuid,uuid,boolean,uuid,text,text) from public,anon,authenticated;
grant execute on function public.cancel_application_registration(uuid,uuid,boolean,uuid,text,text) to service_role;
commit;
