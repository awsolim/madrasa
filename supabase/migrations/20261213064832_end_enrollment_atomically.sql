begin;
-- Dry-run validates deployment and pointers before any provider cancellation.
create or replace function public.finish_student_enrollment(
  p_program_id uuid,p_student_id uuid,p_actor_id uuid,p_enrollment_id uuid,
  p_subscription_id text,p_terms_id uuid,p_request_terms_id uuid,
  p_cancelled_ids text[],p_checkout_ids text[],p_message text,p_apply boolean default true
) returns boolean language plpgsql security invoker set search_path=public,pg_temp as $$
declare e public.enrollments; s public.program_subscriptions; r public.enrollment_requests; p public.programs;
begin
  if public.can_manage_program_enrollments(p_program_id,p_actor_id) is distinct from true then raise exception 'Enrollment access required.'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_program_id::text||':'||p_student_id::text,0));
  select * into p from public.programs where id=p_program_id for update;
  if p.id is null or p.publication_status='archived' or p.lifecycle_operation_id is not null then raise exception 'This class is not available for enrollment changes.'; end if;
  select * into r from public.enrollment_requests where program_id=p_program_id and student_profile_id=p_student_id for update;
  select * into e from public.enrollments where program_id=p_program_id and student_profile_id=p_student_id for update;
  select * into s from public.program_subscriptions where program_id=p_program_id and student_profile_id=p_student_id for update;
  if e.id is distinct from p_enrollment_id then raise exception 'Enrollment changed. Reopen the student file.'; end if;
  if e.status in ('withdrawn','kicked','inactive','cancelled','canceled') then return true; end if;
  if exists(select 1 from public.program_cycle_adjustments where program_id=p_program_id and student_profile_id=p_student_id and status in ('processing','review')) then raise exception 'Finish or cancel the pending payment adjustment before ending enrollment.'; end if;
  if s.stripe_subscription_id is distinct from p_subscription_id or s.payment_terms_id is distinct from p_terms_id or r.payment_terms_id is distinct from p_request_terms_id then raise exception 'The payment arrangement changed. Review before ending enrollment.'; end if;
  if exists(select 1 from public.program_payment_terms t where t.program_id=p_program_id and t.student_profile_id=p_student_id and t.stripe_subscription_id is not null and not(t.stripe_subscription_id=any(coalesce(p_cancelled_ids,array[]::text[])))) then raise exception 'A billing subscription was not checked. Review before ending enrollment.'; end if;
  if s.stripe_subscription_id is not null and not(s.stripe_subscription_id=any(coalesce(p_cancelled_ids,array[]::text[]))) then raise exception 'Recurring billing was not checked.'; end if;
  if exists(select 1 from public.program_payment_terms t where t.program_id=p_program_id and t.student_profile_id=p_student_id and t.status in ('payment_required','checkout_pending') and (
    (t.stripe_checkout_session_id is not null and not(t.stripe_checkout_session_id=any(coalesce(p_checkout_ids,array[]::text[]))))
    or (t.opening_checkout_quote is not null and t.stripe_checkout_session_id is null and (t.opening_checkout_quote->>'expiresAt')::bigint>extract(epoch from now()))
  )) then raise exception 'Checkout changed or is still being prepared. Recheck before ending enrollment.'; end if;
  if not p_apply then return false; end if;
  update public.enrollments set status='withdrawn' where id=e.id;
  update public.program_subscriptions set status='canceled',cancel_at_period_end=false,ended_at=now(),updated_at=now() where id=s.id;
  update public.program_payment_terms set status='ended',updated_at=now() where program_id=p_program_id and student_profile_id=p_student_id and status not in ('superseded','cancelled','ended');
  update public.enrollment_requests set status='cancelled',decision_note=p_message,review_note=p_message,student_dismissed_at=null where id=r.id;
  update public.withdrawal_requests set status='approved',reviewed_by=p_actor_id,reviewed_at=now(),decision_note='Enrollment ended by staff. Existing balances remain payable.' where program_id=p_program_id and student_profile_id=p_student_id and status='pending';
  insert into public.program_finance_audit_events(program_id,student_profile_id,actor_profile_id,event_type,summary,metadata)
    values(p_program_id,p_student_id,p_actor_id,'student_removed','Enrollment and future billing ended. Existing balances and history retained.',jsonb_build_object('enrollmentId',e.id,'stripeSubscriptionIds',p_cancelled_ids,'message',p_message));
  return true;
end $$;
revoke all on function public.finish_student_enrollment(uuid,uuid,uuid,uuid,text,uuid,uuid,text[],text[],text,boolean) from public,anon,authenticated;
grant execute on function public.finish_student_enrollment(uuid,uuid,uuid,uuid,text,uuid,uuid,text[],text[],text,boolean) to service_role;
-- Keep the legacy analytics RPC available for older deployments. The new
-- overview returns aggregates only; transaction browsing is searched/paginated.
create or replace function public.get_program_finance_overview(p_program_id uuid)
returns jsonb language plpgsql stable security invoker
set search_path = public, pg_temp as $$
declare
  v_program public.programs;
  v_launch date;
  v_end date;
  v_months jsonb;
  v_payments jsonb;
  v_subscriptions jsonb;
begin
  select * into v_program from public.programs where id = p_program_id;
  if v_program.id is null then return jsonb_build_object('error', 'Class not found.', 'hasAccess', false); end if;
  if not coalesce(public.can_manage_program_finances(p_program_id, auth.uid()), false) then
    return jsonb_build_object('error', null, 'hasAccess', false);
  end if;
  v_launch := coalesce(v_program.start_date, v_program.created_at::date);
  v_end := least(coalesce(v_program.end_date, current_date), current_date);
  select jsonb_build_object(
    'paymentRecordCount', count(*), 'totalCollectedCents', coalesce(sum(amount_cents), 0),
    'collectedThisMonthCents', coalesce(sum(amount_cents) filter (where paid_at >=
      date_trunc('month', now() at time zone 'America/Edmonton') at time zone 'America/Edmonton'), 0)
  ) into v_payments from public.program_payments where program_id = p_program_id;
  select jsonb_build_object(
    'activePaidSubscriptions', count(distinct student_profile_id) filter (where stripe_subscription_id is not null and status in ('active', 'trialing', 'past_due')),
    'projectedMonthlyCents', coalesce(sum(case when payment_type = 'monthly' then amount_cents when payment_type = 'annual' then round(amount_cents / 12.0)::integer else 0 end)
      filter (where status in ('active', 'trialing', 'past_due') and not coalesce(payment_waived, false)), 0),
    'needsAttention', count(distinct student_profile_id) filter (where status in ('past_due', 'unpaid', 'incomplete', 'incomplete_expired')),
    'waivedStudents', count(distinct student_profile_id) filter (where payment_waived = true or payment_type = 'waived')
  ) into v_subscriptions from public.program_subscriptions s where program_id = p_program_id and exists (select 1 from public.enrollments e where e.program_id=s.program_id and e.student_profile_id=s.student_profile_id and e.status='active');
  select coalesce(jsonb_agg(jsonb_build_object('month', to_char(month_start, 'YYYY-MM'), 'amountCents', amount_cents) order by month_start), '[]'::jsonb)
  into v_months from (
    select series.month_start, coalesce(sum(payment.amount_cents), 0) as amount_cents
    from generate_series(date_trunc('year', v_launch::timestamp), date_trunc('year', v_end::timestamp) + interval '11 months', interval '1 month') series(month_start)
    left join public.program_payments payment on payment.program_id = p_program_id
      and payment.paid_at >= series.month_start and payment.paid_at < series.month_start + interval '1 month'
    group by series.month_start
  ) months;
  return v_payments || v_subscriptions || jsonb_build_object(
    'error', null, 'hasAccess', true, 'launchedAt', v_launch, 'reportingEndsAt', v_end,
    'currency', coalesce((select currency from public.program_payments where program_id = p_program_id order by paid_at desc limit 1), 'cad'),
    'activeStudents', (select count(distinct student_profile_id) from public.enrollments where program_id = p_program_id and status = 'active'),
    'pendingApplications', (select count(*) from public.enrollment_requests where program_id = p_program_id and status = 'pending'),
    'waitlistedStudents', (select count(*) from public.enrollment_requests where program_id = p_program_id and status = 'waitlisted' and student_dismissed_at is null),
    'monthlyRevenue', v_months
  );
end;
$$;


revoke all on function public.get_program_finance_overview(uuid) from public,anon;
grant execute on function public.get_program_finance_overview(uuid) to authenticated;
commit;
