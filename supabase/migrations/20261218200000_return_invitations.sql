begin;
alter table public.program_payment_terms add column if not exists returning_enrollment_id uuid;
alter table public.program_payment_terms add column if not exists return_context jsonb;

-- Reuse the one application per student/class, with a fresh agreement. The old
-- enrollment stays inactive until the family's normal confirmation completes.
create or replace function public.invite_student_back(p_terms jsonb,p_expected_terms_id uuid,p_enrollment_id uuid,p_operation_id uuid,p_track_ids uuid[])
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare r public.enrollment_requests; e public.enrollments; p public.programs; t public.program_payment_terms; actor uuid := (p_terms->>'approved_by')::uuid; parent_id uuid;
begin
  if actor is null or p_operation_id is null then raise exception 'A reviewed invitation is required.'; end if;
  select * into p from public.programs where id=(p_terms->>'program_id')::uuid for update;
  if p.id is null or p.mosque_id is distinct from (p_terms->>'mosque_id')::uuid or p.publication_status<>'published' or p.lifecycle_status not in ('active','upcoming') or p.lifecycle_operation_id is not null or p.access_ends_at is not null then raise exception 'This class is not available for re-enrollment.'; end if;
  if public.can_manage_program_enrollments(p.id,actor) is distinct from true or public.can_decide_program_applications(p.id,actor) is distinct from true or (p.is_paid and public.can_manage_program_finances(p.id,actor) is distinct from true) then raise exception 'Enrollment and application decision access required; paid classes also require finance access.'; end if;
  select * into r from public.enrollment_requests where program_id=p.id and student_profile_id=(p_terms->>'student_profile_id')::uuid for update;
  select * into e from public.enrollments where id=p_enrollment_id and program_id=p.id and student_profile_id=(p_terms->>'student_profile_id')::uuid for update;
  select * into t from public.program_payment_terms where id=p_operation_id;
  if t.id is not null then
    if t.program_id=p.id and t.student_profile_id=e.student_profile_id and t.returning_enrollment_id=e.id and r.payment_terms_id=t.id then return to_jsonb(t); end if;
    raise exception 'This invitation has already changed. Refresh the student file.';
  end if;
  if e.id is null or e.status not in ('withdrawn','kicked','inactive','cancelled','canceled') then raise exception 'An inactive enrollment is required.'; end if;
  if r.payment_terms_id is distinct from p_expected_terms_id then raise exception 'Registration changed. Refresh the student file.'; end if;
  if r.id is not null and r.admission_completed_at is null and r.status='approved' then raise exception 'A return invitation is already pending.'; end if;
  if exists(select 1 from public.program_subscriptions s where s.program_id=p.id and s.student_profile_id=e.student_profile_id and s.status in ('active','trialing','past_due','unpaid','paused','checkout_started')) then raise exception 'Previous billing must be fully ended before re-enrollment.'; end if;
  if exists(select 1 from public.program_cycle_adjustments a where a.program_id=p.id and a.student_profile_id=e.student_profile_id and a.status in ('scheduled','processing','review')) then raise exception 'Finish the existing payment adjustment first.'; end if;
  if (select coalesce(jsonb_agg(id::text order by id::text),'[]'::jsonb) from public.program_payment_terms where program_id=p.id and student_profile_id=e.student_profile_id) is distinct from p_terms->'return_context'->'priorTermsIds' then raise exception 'Billing history changed. Review the invitation again.'; end if;
  parent_id := nullif(p_terms->>'parent_profile_id','')::uuid;
  if exists(select 1 from public.profiles where id=e.student_profile_id and account_type='child') and parent_id is null then raise exception 'A linked parent is required.'; end if;
  if parent_id is not null and not exists(select 1 from public.parent_child_links where child_profile_id=e.student_profile_id and parent_profile_id=parent_id and mosque_id=p.mosque_id) then raise exception 'The parent link changed. Refresh the invitation.'; end if;
  if cardinality(p_track_ids) is distinct from (select count(distinct x)::integer from unnest(p_track_ids) x) or exists(select 1 from unnest(p_track_ids) x where not exists(select 1 from public.program_tracks tr where tr.id=x and tr.program_id=p.id)) then raise exception 'Choose valid class sections.'; end if;
  if exists(select 1 from public.program_tracks where program_id=p.id) and coalesce(cardinality(p_track_ids),0)=0 then raise exception 'Choose a class section.'; end if;
  if exists(select 1 from public.program_tracks tr where tr.id=any(p_track_ids) and tr.capacity is not null and (select count(*) from public.enrollments en where en.program_id=p.id and en.status='active' and (en.program_track_id=tr.id or exists(select 1 from public.enrollment_tracks et where et.enrollment_id=en.id and et.program_track_id=tr.id)))>=tr.capacity) then raise exception 'This section is full. Choose another section or review capacity before inviting the student.'; end if;
  if p_terms->>'payment_type' not in ('free','waived','monthly') or (p.is_paid and p_terms->>'payment_type'='free') then raise exception 'Choose supported return payment terms.'; end if;
  if p_terms->>'payment_type'='monthly' and (p.monthly_billing_anchor<>'first_of_month' or p_terms->'opening_tuition' is null or p_terms->'opening_tuition'='null'::jsonb or (p_terms->>'amount_cents')::integer<50) then raise exception 'Reviewed calendar-month tuition is required.'; end if;
  if r.id is null then
    insert into public.enrollment_requests(id,mosque_id,program_id,student_profile_id,parent_profile_id,status,requested_at,admission_source)
    values((p_terms->>'enrollment_request_id')::uuid,p.mosque_id,p.id,e.student_profile_id,parent_id,'cancelled',now(),'application') returning * into r;
  elsif r.id is distinct from (p_terms->>'enrollment_request_id')::uuid then raise exception 'The application changed. Refresh the invitation.';
  end if;
  insert into public.program_finance_audit_events(program_id,student_profile_id,actor_profile_id,event_type,summary,metadata)
  values(p.id,e.student_profile_id,actor,'return_invited','Return invitation sent; awaiting family confirmation.',jsonb_build_object('enrollmentRequestId',r.id,'invitationTermsId',p_operation_id,'previousApplication',to_jsonb(r),'previousEnrollment',to_jsonb(e),'returnContext',p_terms->'return_context'));
  update public.program_payment_terms set status='superseded',updated_at=now() where enrollment_request_id=r.id and status not in ('superseded','cancelled','ended');
  t := jsonb_populate_record(null::public.program_payment_terms,p_terms||jsonb_build_object('id',p_operation_id,'enrollment_request_id',r.id,'returning_enrollment_id',e.id,'created_at',now(),'updated_at',now()));
  insert into public.program_payment_terms select (t).*;
  update public.enrollment_requests set parent_profile_id=parent_id,program_track_id=p_track_ids[1],status='approved',requested_at=now(),reviewed_at=now(),reviewed_by=actor,review_note=t.internal_note,decision_note=t.internal_note,
    payment_terms_id=t.id,payment_type='monthly',approved_price_monthly_cents=t.amount_cents,approved_price_annual_cents=null,
    payment_bypassed=t.payment_type in ('free','waived'),payment_bypass_external=false,admission_completed_at=null,student_dismissed_at=null,teacher_dismissed_at=null where id=r.id;
  delete from public.enrollment_request_tracks where enrollment_request_id=r.id;
  insert into public.enrollment_request_tracks(enrollment_request_id,program_track_id) select r.id,unnest(p_track_ids);
  return to_jsonb(t);
end $$;
revoke all on function public.invite_student_back(jsonb,uuid,uuid,uuid,uuid[]) from public,anon,authenticated;
grant execute on function public.invite_student_back(jsonb,uuid,uuid,uuid,uuid[]) to service_role;

-- Old hosted checkouts and late webhook deliveries must never complete a newer
-- invitation that reuses the student's historical application row.
do $$ begin
  if to_regprocedure('public.finalize_paid_program_enrollment_before_returns(jsonb)') is null then
    alter function public.finalize_paid_program_enrollment(jsonb) rename to finalize_paid_program_enrollment_before_returns;
  end if;
end $$;
revoke all on function public.finalize_paid_program_enrollment_before_returns(jsonb) from public,anon,authenticated,service_role;
create or replace function public.finalize_paid_program_enrollment(p_payload jsonb)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare r public.enrollment_requests; t public.program_payment_terms;
begin
  if auth.role()<>'service_role' then raise exception 'Service role required.'; end if;
  select * into r from public.enrollment_requests where id=(p_payload->>'enrollmentRequestId')::uuid for update;
  if r.payment_terms_id is distinct from nullif(p_payload->>'paymentTermsId','')::uuid then raise exception 'Checkout belongs to an earlier registration agreement.'; end if;
  select * into t from public.program_payment_terms where id=r.payment_terms_id;
  if t.returning_enrollment_id is not null and (t.status in ('ended','cancelled','superseded') or t.stripe_checkout_session_id is distinct from p_payload->>'stripeCheckoutSessionId') then raise exception 'Return checkout no longer matches the current invitation.'; end if;
  return public.finalize_paid_program_enrollment_before_returns(p_payload);
end $$;
revoke all on function public.finalize_paid_program_enrollment(jsonb) from public,anon,authenticated;
grant execute on function public.finalize_paid_program_enrollment(jsonb) to service_role;

create or replace function public.finalize_return_no_payment(p_enrollment_request_id uuid,p_terms_id uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare r public.enrollment_requests;
begin
  if auth.role()<>'service_role' then raise exception 'Service role required.'; end if;
  select * into r from public.enrollment_requests where id=p_enrollment_request_id for update;
  if r.payment_terms_id is distinct from p_terms_id or not exists(select 1 from public.program_payment_terms where id=p_terms_id and returning_enrollment_id is not null) then raise exception 'Return terms changed. Review the new invitation.'; end if;
  return public.finalize_no_payment_program_enrollment(p_enrollment_request_id);
end $$;
revoke all on function public.finalize_return_no_payment(uuid,uuid) from public,anon,authenticated;
grant execute on function public.finalize_return_no_payment(uuid,uuid) to service_role;

create or replace function public.guard_return_enrollment_activation()
returns trigger language plpgsql security invoker set search_path=public,pg_temp as $$
declare r public.enrollment_requests; t public.program_payment_terms; p public.programs; tr record;
begin
  if new.status<>'active' then return new; end if;
  -- INSERT ... ON CONFLICT also runs BEFORE INSERT on the attempted row.
  -- The matching UPDATE performs the checks and logs the return exactly once.
  if tg_op='INSERT' and exists(select 1 from public.enrollments where program_id=new.program_id and student_profile_id=new.student_profile_id) then return new; end if;
  select * into r from public.enrollment_requests where program_id=new.program_id and student_profile_id=new.student_profile_id;
  select * into t from public.program_payment_terms where id=r.payment_terms_id;
  if t.returning_enrollment_id is null then return new; end if;
  if tg_op='UPDATE' and old.status='active' then new.created_at := old.created_at; return new; end if;
  select * into p from public.programs where id=new.program_id for update;
  if p.publication_status<>'published' or p.lifecycle_status not in ('active','upcoming') or p.lifecycle_operation_id is not null or p.access_ends_at is not null then raise exception 'This class is no longer available for re-enrollment.'; end if;
  if r.status<>'approved' or t.status in ('ended','cancelled','superseded') then raise exception 'An approved return invitation is required.'; end if;
  if r.parent_profile_id is not null and not exists(select 1 from public.parent_child_links where child_profile_id=new.student_profile_id and parent_profile_id=r.parent_profile_id and mosque_id=p.mosque_id) then raise exception 'The parent link changed.'; end if;
  for tr in select pt.* from public.program_tracks pt join public.enrollment_request_tracks rt on rt.program_track_id=pt.id where rt.enrollment_request_id=r.id order by pt.id for update of pt loop
    -- A completed paid Checkout must not be left unadmitted. Capacity is checked
    -- before invitation; unpaid confirmations can safely stop here if it fills.
    if t.payment_type in ('free','waived') and tr.capacity is not null and (select count(*) from public.enrollments e where e.program_id=new.program_id and e.status='active' and e.student_profile_id<>new.student_profile_id and (e.program_track_id=tr.id or exists(select 1 from public.enrollment_tracks et where et.enrollment_id=e.id and et.program_track_id=tr.id))) >= tr.capacity then raise exception 'This section is full. Contact the director before completing re-enrollment.'; end if;
  end loop;
  if tg_op='UPDATE' then new.created_at := old.created_at; end if;
  insert into public.program_finance_audit_events(program_id,student_profile_id,actor_profile_id,event_type,summary,metadata)
  values(new.program_id,new.student_profile_id,null,'student_returned','Re-enrollment confirmed.',jsonb_build_object('enrollmentRequestId',r.id,'invitationTermsId',t.id,'returnedAt',now()));
  return new;
end $$;
drop trigger if exists return_enrollment_activation_guard on public.enrollments;
create trigger return_enrollment_activation_guard before insert or update of status on public.enrollments for each row execute function public.guard_return_enrollment_activation();
commit;
