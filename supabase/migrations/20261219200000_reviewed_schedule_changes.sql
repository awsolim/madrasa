begin;
alter table public.program_payment_terms add column if not exists section_reserved_until timestamptz;
-- Existing hosted sessions may still be payable during rollout. Keep their
-- places conservatively until their normal Checkout expiry window passes.
update public.program_payment_terms set section_reserved_until=now()+interval '26 hours' where status='checkout_pending' and section_reserved_until is null;
-- A continuing subscription may have several historical price agreements, but
-- only one current agreement. Keep the old subscription ID for invoice history.
drop index if exists public.program_payment_terms_subscription_unique;
create unique index program_payment_terms_subscription_unique on public.program_payment_terms(stripe_subscription_id)
where stripe_subscription_id is not null and status not in ('superseded','cancelled','ended');
-- A proposal extends the existing switch-request concept; no second enrollment.
alter table public.program_track_switch_requests add column if not exists change_details jsonb;
alter table public.program_track_switch_requests add column if not exists effective_at timestamptz;
alter table public.program_track_switch_requests add column if not exists recipient_profile_id uuid references public.profiles(id);
alter table public.program_track_switch_requests add column if not exists lease_until timestamptz;
alter table public.program_track_switch_requests add column if not exists notifications_sent_at timestamptz;
alter table public.program_track_switch_requests drop constraint if exists program_track_switch_requests_status_check;
alter table public.program_track_switch_requests add constraint program_track_switch_requests_status_check check(status in ('pending','approved','rejected','awaiting_acceptance','processing','scheduled','cancelling','applied','declined','cancelled','review'));
create unique index if not exists one_live_reviewed_schedule_change on public.program_track_switch_requests(enrollment_id)
where change_details is not null and status in ('awaiting_acceptance','processing','scheduled','cancelling','review');

-- Count each student once, including a checkout already being prepared and
-- confirmed future section changes. A family offer alone does not hold a seat.
create or replace function public.schedule_section_occupancy(p_track uuid,p_exclude uuid) returns bigint
language sql stable security definer set search_path=public,pg_temp as $$
 select count(*) from (
 select e.student_profile_id from enrollments e where e.status='active' and (e.program_track_id=p_track or exists(select 1 from enrollment_tracks et where et.enrollment_id=e.id and et.program_track_id=p_track))
 union select r.student_profile_id from enrollment_requests r join program_payment_terms t on t.id=r.payment_terms_id
 where r.status='approved' and r.admission_completed_at is null and t.status='checkout_pending' and t.section_reserved_until>now() and (r.program_track_id=p_track or exists(select 1 from enrollment_request_tracks rt where rt.enrollment_request_id=r.id and rt.program_track_id=p_track))
 union select c.student_profile_id from program_track_switch_requests c where c.change_details is not null and c.status in ('processing','scheduled','review','cancelling') and p_track=any(c.to_track_ids)
 ) occupants where student_profile_id<>p_exclude;
$$;
revoke all on function public.schedule_section_occupancy(uuid,uuid) from public,anon,authenticated;
grant execute on function public.schedule_section_occupancy(uuid,uuid) to service_role;

create or replace function public.check_schedule_section_space(p_program uuid,p_student uuid,p_tracks uuid[]) returns void
language plpgsql security invoker set search_path=public,pg_temp as $$
declare tr program_tracks;
begin
 perform 1 from programs where id=p_program for update;
 for tr in select * from program_tracks where program_id=p_program and id=any(p_tracks) order by id for update loop
   if tr.capacity is not null and schedule_section_occupancy(tr.id,p_student)>=tr.capacity then raise exception 'The selected section is full or has a reserved place.'; end if;
 end loop;
end $$;
revoke all on function public.check_schedule_section_space(uuid,uuid,uuid[]) from public,anon,authenticated;
grant execute on function public.check_schedule_section_space(uuid,uuid,uuid[]) to service_role;

create or replace function public.reserve_schedule_checkout(p_terms uuid) returns void
language plpgsql security invoker set search_path=public,pg_temp as $$
declare t program_payment_terms; r enrollment_requests; ids uuid[];
begin
 select * into t from program_payment_terms where id=p_terms;
 if t.id is null then raise exception 'The payment agreement is missing.'; end if;
 perform 1 from programs where id=t.program_id for update;
 select * into r from enrollment_requests where id=t.enrollment_request_id for update;
 if r.id is null or r.status<>'approved' or r.payment_terms_id is distinct from t.id or t.status not in ('payment_required','checkout_pending') then raise exception 'Registration changed. Review it before checkout.'; end if;
 if r.admission_completed_at is not null then return; end if;
 ids:=array(select program_track_id from enrollment_request_tracks where enrollment_request_id=r.id);
 if cardinality(ids)=0 and r.program_track_id is not null then ids:=array[r.program_track_id]; end if;
 perform check_schedule_section_space(t.program_id,t.student_profile_id,ids);
 update program_payment_terms set status='checkout_pending',section_reserved_until=greatest(coalesce(section_reserved_until,now()),now()+interval '26 hours'),updated_at=now() where id=t.id;
end $$;
revoke all on function public.reserve_schedule_checkout(uuid) from public,anon,authenticated;
grant execute on function public.reserve_schedule_checkout(uuid) to service_role;

create or replace function public.schedule_change_snapshot(p_enrollment_id uuid) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select jsonb_build_object('enrollmentId',e.id,'status',e.status,'tracks',coalesce((select jsonb_agg(program_track_id::text order by program_track_id::text) from enrollment_tracks where enrollment_id=e.id),'[]'::jsonb),
 'primaryTrack',e.program_track_id,'subscriptionId',s.stripe_subscription_id,'priceId',s.stripe_price_id,'amountCents',s.amount_cents,'subscriptionStatus',s.status,'termsId',s.payment_terms_id,'requestTermsId',r.payment_terms_id,
 'programRules',(select jsonb_build_object('publication',publication_status,'lifecycle',lifecycle_status,'endDate',end_date,'timeZone',schedule_timezone,'selectionMode',track_selection_mode,'selectionCount',track_selection_count,'age',age_range_text,'audience',audience_gender) from programs where id=e.program_id),
 'trackOptions',(select jsonb_agg(jsonb_build_object('id',tr.id,'active',tr.is_active,'capacity',tr.capacity,'ageMin',tr.age_min,'ageMax',tr.age_max,'gender',tr.gender_override) order by tr.id) from program_tracks tr where tr.program_id=e.program_id),
 'eligibility',(select jsonb_build_object('age',age,'dateOfBirth',date_of_birth,'gender',gender) from profiles where id=e.student_profile_id))
 from enrollments e left join program_subscriptions s on s.program_id=e.program_id and s.student_profile_id=e.student_profile_id
 left join enrollment_requests r on r.program_id=e.program_id and r.student_profile_id=e.student_profile_id where e.id=p_enrollment_id;
$$;
revoke all on function public.schedule_change_snapshot(uuid) from public,anon,authenticated;
grant execute on function public.schedule_change_snapshot(uuid) to service_role;

create or replace function public.save_reviewed_schedule_change(p_id uuid,p_actor uuid,p_enrollment uuid,p_tracks uuid[],p_snapshot jsonb,p_details jsonb,p_effective timestamptz,p_recipient uuid)
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare e enrollments; p programs; c program_track_switch_requests; tr program_tracks; used integer;
begin
 select * into e from enrollments where id=p_enrollment;
 select * into p from programs where id=e.program_id for update;
 select * into e from enrollments where id=p_enrollment for update;
 if e.id is null or e.status<>'active' then raise exception 'Only an enrolled student can change schedule.'; end if;
 if can_manage_program_enrollments(p.id,p_actor) is distinct from true or (p.is_paid and can_manage_program_finances(p.id,p_actor) is distinct from true) then raise exception 'Schedule and finance permission required.'; end if;
 select * into c from program_track_switch_requests where id=p_id;
 if c.id is not null and c.change_details is not null then
   if c.enrollment_id=e.id and c.requested_by=p_actor then return to_jsonb(c); end if;
   raise exception 'This change belongs to another student.';
 end if;
 if p.lifecycle_operation_id is not null or p.access_ends_at is not null or p.publication_status<>'published' or p.lifecycle_status not in ('active','upcoming') then raise exception 'This class is not available for schedule changes.'; end if;
 if schedule_change_snapshot(e.id) is distinct from p_snapshot then raise exception 'The enrollment changed. Review it again.'; end if;
 if p_recipient<>e.student_profile_id and not exists(select 1 from parent_child_links where mosque_id=p.mosque_id and child_profile_id=e.student_profile_id and parent_profile_id=p_recipient) then raise exception 'The parent relationship changed.'; end if;
 if exists(select 1 from profiles where id=e.student_profile_id and account_type='child') and p_recipient=e.student_profile_id then raise exception 'A linked parent must review this change.'; end if;
 if p_effective<now()-interval '30 seconds' or (coalesce((p_details->>'requiresAcceptance')::boolean,false) and p_effective<now()+interval '5 minutes') then raise exception 'Choose a future start date.'; end if;
 if exists(select 1 from program_cycle_adjustments where program_id=p.id and student_profile_id=e.student_profile_id and status in ('scheduled','processing','review')) then raise exception 'Finish the existing payment adjustment first.'; end if;
 if exists(select 1 from program_track_switch_requests where enrollment_id=e.id and status='pending' and id<>p_id) then raise exception 'Resolve the existing schedule request first.'; end if;
 if c.id is not null and (c.status<>'pending' or c.enrollment_id<>e.id) then raise exception 'This request has changed.'; end if;
 if coalesce(cardinality(p_tracks),0)=0 or cardinality(p_tracks)<>(select count(distinct id) from unnest(p_tracks) id) or exists(select 1 from unnest(p_tracks) id where not exists(select 1 from program_tracks where program_id=p.id and program_tracks.id=id and is_active)) then raise exception 'Choose available sections.'; end if;
 perform check_schedule_section_space(p.id,e.student_profile_id,p_tracks);
 insert into program_track_switch_requests(id,program_id,enrollment_id,student_profile_id,from_track_ids,to_track_ids,status,requested_by,change_details,effective_at,recipient_profile_id)
 values(p_id,p.id,e.id,e.student_profile_id,coalesce(array(select jsonb_array_elements_text(p_snapshot->'tracks')::uuid),'{}'),p_tracks,case when (p_details->>'requiresAcceptance')::boolean then 'awaiting_acceptance' else 'processing' end,p_actor,p_details||jsonb_build_object('snapshot',p_snapshot),p_effective,p_recipient)
 on conflict(id) do update set from_track_ids=excluded.from_track_ids,to_track_ids=excluded.to_track_ids,status=excluded.status,requested_by=excluded.requested_by,change_details=excluded.change_details,effective_at=excluded.effective_at,recipient_profile_id=excluded.recipient_profile_id,notifications_sent_at=null returning * into c;
 insert into program_finance_audit_events(program_id,student_profile_id,actor_profile_id,event_type,summary,metadata) values(p.id,e.student_profile_id,p_actor,'schedule_change_proposed','Schedule change reviewed.',jsonb_build_object('changeId',c.id,'details',c.change_details,'effectiveAt',p_effective));
 return to_jsonb(c);
end $$;
revoke all on function public.save_reviewed_schedule_change(uuid,uuid,uuid,uuid[],jsonb,jsonb,timestamptz,uuid) from public,anon,authenticated;
grant execute on function public.save_reviewed_schedule_change(uuid,uuid,uuid,uuid[],jsonb,jsonb,timestamptz,uuid) to service_role;

create or replace function public.respond_schedule_change(p_id uuid,p_actor uuid,p_action text) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare c program_track_switch_requests; p programs;
begin
 select * into c from program_track_switch_requests where id=p_id;
 select * into p from programs where id=c.program_id;
 perform 1 from programs where id=c.program_id for update;
 select * into c from program_track_switch_requests where id=p_id for update;
 if c.id is null or c.change_details is null then raise exception 'Schedule change not found.'; end if;
 if p_action in ('cancel','retry') then
   if can_manage_program_enrollments(p.id,p_actor) is distinct from true or (p.is_paid and can_manage_program_finances(p.id,p_actor) is distinct from true) then raise exception 'Schedule and finance permission required.'; end if;
   if c.status not in ('awaiting_acceptance','processing','scheduled','review','cancelling') then raise exception 'This change is already finished.'; end if;
   if c.lease_until>now() then raise exception 'The change is being processed. Please retry shortly.'; end if;
   if p_action='retry' then
     if c.status<>'review' then raise exception 'Only a change needing review can be retried.'; end if;
     update program_track_switch_requests set status='processing',change_details=change_details-'error' where id=c.id returning * into c;
     return to_jsonb(c);
   end if;
   if c.effective_at<=now() and c.status not in ('awaiting_acceptance','review') then raise exception 'The start date has arrived. Review its current state before cancelling.'; end if;
   update program_track_switch_requests set status=case when c.change_details->>'scheduleId' is not null or coalesce((c.change_details->>'priceChanged')::boolean,false) and c.status<>'awaiting_acceptance' then 'cancelling' else 'cancelled' end where id=c.id returning * into c;
 else
   if c.recipient_profile_id<>p_actor or (p_actor<>c.student_profile_id and not exists(select 1 from parent_child_links where mosque_id=p.mosque_id and child_profile_id=c.student_profile_id and parent_profile_id=p_actor)) then raise exception 'This change is not addressed to you.'; end if;
   if c.status<>'awaiting_acceptance' then return to_jsonb(c); end if;
   if p_action not in ('accept','decline') then raise exception 'Choose accept or decline.'; end if;
   if p_action='accept' and (c.effective_at<=now()+interval '5 minutes' or schedule_change_snapshot(c.enrollment_id) is distinct from c.change_details->'snapshot') then raise exception 'The terms or start date changed. Ask the teacher to review the proposal.'; end if;
   if p_action='accept' then perform check_schedule_section_space(p.id,c.student_profile_id,c.to_track_ids); end if;
   update program_track_switch_requests set status=case when p_action='accept' then 'processing' else 'declined' end,decided_by=p_actor,decided_at=now(),notifications_sent_at=null where id=c.id returning * into c;
 end if;
 return to_jsonb(c);
end $$;
revoke all on function public.respond_schedule_change(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.respond_schedule_change(uuid,uuid,text) to service_role;

create or replace function public.claim_schedule_change(p_id uuid) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare c program_track_switch_requests;
begin
 select * into c from program_track_switch_requests where id=p_id for update;
 if c.change_details is null or c.status not in ('processing','scheduled','cancelling') or c.lease_until>now() then return null; end if;
 update program_track_switch_requests set lease_until=now()+interval '2 minutes' where id=p_id returning * into c;
 return to_jsonb(c);
end $$;
revoke all on function public.claim_schedule_change(uuid) from public,anon,authenticated;
grant execute on function public.claim_schedule_change(uuid) to service_role;

create or replace function public.apply_schedule_change(p_id uuid,p_verified_price text default null) returns boolean
language plpgsql security invoker set search_path=public,pg_temp as $$
declare c program_track_switch_requests; e enrollments; p programs; t program_payment_terms; old_id uuid;
begin
 select * into c from program_track_switch_requests where id=p_id;
 select * into p from programs where id=c.program_id for update;
 select * into c from program_track_switch_requests where id=p_id for update;
 if c.status='applied' then return true; end if;
 if c.status not in ('processing','scheduled') or c.effective_at>now() then return false; end if;
 select * into e from enrollments where id=c.enrollment_id for update;
 if e.status<>'active' or p.lifecycle_operation_id is not null or p.access_ends_at is not null or p.lifecycle_status not in ('active','upcoming') then raise exception 'Enrollment or class changed. Review this schedule change.'; end if;
 if coalesce((c.change_details->>'priceChanged')::boolean,false) then
   if (schedule_change_snapshot(e.id)-array['priceId','subscriptionStatus','eligibility']) is distinct from ((c.change_details->'snapshot')-array['priceId','subscriptionStatus','eligibility']) then raise exception 'The enrollment changed. Review the payment and schedule together.'; end if;
   if p_verified_price is null or p_verified_price is distinct from c.change_details->>'newPriceId' then raise exception 'The new recurring price has not been verified.'; end if;
   old_id:=(c.change_details->'snapshot'->>'termsId')::uuid;
   select * into t from program_payment_terms where id=old_id for update;
   if t.id is null then raise exception 'The original agreement is missing.'; end if;
   -- A new agreement preserves the price of all historical payments.
   t.id:=c.id; t.amount_cents:=(c.change_details->>'amountCents')::integer; t.status:='active'; t.approved_by:=c.requested_by; t.approved_at:=c.requested_at; t.created_at:=now(); t.updated_at:=now(); t.stripe_subscription_schedule_id:=c.change_details->>'scheduleId'; t.internal_note:='Reviewed schedule change';
   t.stripe_checkout_session_id:=null; t.stripe_invoice_id:=null; t.stripe_payment_intent_id:=null; t.opening_tuition:=null; t.opening_checkout_quote:=null; t.section_reserved_until:=null; t.superseded_by_payment_terms_id:=null;
   update program_payment_terms set status='superseded',updated_at=now() where id=old_id;
   insert into program_payment_terms select (t).* on conflict(id) do nothing;
   update program_payment_terms set superseded_by_payment_terms_id=t.id where id=old_id;
   update program_subscriptions set amount_cents=t.amount_cents,payment_terms_id=t.id,stripe_price_id=p_verified_price,updated_at=now() where program_id=c.program_id and student_profile_id=c.student_profile_id and stripe_subscription_id=c.change_details->'snapshot'->>'subscriptionId';
   if not found then raise exception 'The subscription changed. Review the payment plan.'; end if;
   update enrollment_requests set payment_terms_id=t.id,approved_price_monthly_cents=case when t.payment_type='monthly' then t.amount_cents else approved_price_monthly_cents end,approved_price_annual_cents=case when t.payment_type='annual' then t.amount_cents else approved_price_annual_cents end where program_id=c.program_id and student_profile_id=c.student_profile_id;
 else
   if schedule_change_snapshot(e.id) is distinct from c.change_details->'snapshot' then raise exception 'The enrollment changed. Review the schedule again.'; end if;
 end if;
 delete from enrollment_tracks where enrollment_id=e.id;
 insert into enrollment_tracks(enrollment_id,program_track_id) select e.id,unnest(c.to_track_ids);
 update enrollments set program_track_id=c.to_track_ids[1] where id=e.id;
 update program_track_switch_requests set status='applied',lease_until=null,notifications_sent_at=null where id=c.id;
 insert into program_finance_audit_events(program_id,student_profile_id,actor_profile_id,event_type,summary,metadata) values(c.program_id,c.student_profile_id,c.requested_by,'schedule_change_applied','Schedule change applied.',jsonb_build_object('changeId',c.id,'fromTrackIds',c.from_track_ids,'toTrackIds',c.to_track_ids,'effectiveAt',c.effective_at));
 return true;
end $$;
revoke all on function public.apply_schedule_change(uuid,text) from public,anon,authenticated;
grant execute on function public.apply_schedule_change(uuid,text) to service_role;

create or replace function public.guard_schedule_section_space() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare e enrollments; ids uuid[];
begin
 if tg_table_name='enrollment_tracks' then
   select * into e from enrollments where id=new.enrollment_id;
   if e.status<>'active' then return new; end if;
   ids:=array[new.program_track_id];
 else
   e:=new;
   if e.status<>'active' or e.program_track_id is null then return new; end if;
   if tg_op='UPDATE' and old.status='active' and old.program_track_id is not distinct from new.program_track_id then return new; end if;
   ids:=array[e.program_track_id];
 end if;
 perform check_schedule_section_space(e.program_id,e.student_profile_id,ids);
 return new;
end $$;
create or replace trigger guard_schedule_track_space before insert or update on enrollment_tracks for each row execute function guard_schedule_section_space();
create or replace trigger guard_schedule_enrollment_space before insert or update on enrollments for each row execute function guard_schedule_section_space();

create or replace function public.guard_pending_schedule_rules() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare program_id_to_check uuid;
begin
 if tg_table_name='programs' then
   program_id_to_check:=old.id;
   if (new.publication_status,new.lifecycle_status,new.lifecycle_operation_id,new.access_ends_at,new.end_date,new.schedule_timezone,new.track_selection_mode,new.track_selection_count,new.age_range_text,new.audience_gender)
      is not distinct from (old.publication_status,old.lifecycle_status,old.lifecycle_operation_id,old.access_ends_at,old.end_date,old.schedule_timezone,old.track_selection_mode,old.track_selection_count,old.age_range_text,old.audience_gender) then return new; end if;
 else
   program_id_to_check:=case when tg_op='INSERT' then new.program_id else old.program_id end;
   if tg_op='UPDATE' and (new.program_id,new.is_active,new.capacity,new.age_min,new.age_max,new.gender_override) is not distinct from (old.program_id,old.is_active,old.capacity,old.age_min,old.age_max,old.gender_override) then return new; end if;
 end if;
 if exists(select 1 from program_track_switch_requests where program_id=program_id_to_check and change_details is not null and status in ('processing','scheduled','cancelling','review')) then raise exception 'Cancel or finish pending schedule changes before changing class sections or rules.'; end if;
 if tg_op='DELETE' then return old; end if; return new;
end $$;
create or replace trigger guard_pending_schedule_program before update on programs for each row execute function guard_pending_schedule_rules();
create or replace trigger guard_pending_schedule_tracks before insert or update or delete on program_tracks for each row execute function guard_pending_schedule_rules();

-- Browsers may still request a change, but cannot inject reviewed terms or
-- bypass family acceptance through the older approval/self-service functions.
create or replace function public.guard_reviewed_schedule_change() returns trigger language plpgsql as $$
declare e enrollments; p programs;
begin
 if current_user in ('anon','authenticated') then
   -- Older installed clients omitted requested_by. Keep their family request
   -- submission compatible while always deriving the actor from authentication.
   if tg_op='INSERT' and new.requested_by is null then new.requested_by:=auth.uid(); end if;
   if new.change_details is not null or new.status<>'pending' or new.recipient_profile_id is not null or new.effective_at is not null or new.requested_by is distinct from auth.uid() then raise exception 'Use the reviewed schedule-change workflow.'; end if;
   select * into e from enrollments where id=new.enrollment_id;
   select * into p from programs where id=new.program_id;
   if e.id is null or e.program_id is distinct from p.id or e.student_profile_id is distinct from new.student_profile_id or e.status<>'active' or p.track_switch_policy not in ('request_only','allowed') then raise exception 'This enrollment is not available for schedule requests.'; end if;
   if new.student_profile_id<>auth.uid() and not exists(select 1 from parent_child_links where parent_profile_id=auth.uid() and child_profile_id=new.student_profile_id and mosque_id=p.mosque_id) then raise exception 'This request is not linked to your family.'; end if;
   if exists(select 1 from program_track_switch_requests where enrollment_id=e.id and id<>new.id and status in ('pending','awaiting_acceptance','processing','scheduled','review','cancelling')) then raise exception 'A schedule change is already pending.'; end if;
 end if;
 return new;
end $$;
create or replace trigger guard_reviewed_schedule_change before insert or update on program_track_switch_requests for each row execute function guard_reviewed_schedule_change();

create or replace function public.approve_track_switch_request(target_request_id uuid,decision_note_text text default null) returns void language plpgsql security definer set search_path=public,pg_temp as $$
begin raise exception 'Open Review change to review the schedule and tuition together.'; end $$;

do $$ begin
 if to_regprocedure('public.update_enrollment_track_selection_before_review(uuid,uuid[])') is null then alter function public.update_enrollment_track_selection(uuid,uuid[]) rename to update_enrollment_track_selection_before_review; end if;
end $$;
revoke all on function public.update_enrollment_track_selection_before_review(uuid,uuid[]) from public,anon,authenticated;
create or replace function public.update_enrollment_track_selection(target_enrollment_id uuid,selected_track_ids uuid[]) returns void language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if exists(select 1 from enrollments e join programs p on p.id=e.program_id where e.id=target_enrollment_id and (p.is_paid or e.status<>'active')) then raise exception 'Send a schedule-change request for teacher review.'; end if;
 if exists(select 1 from program_track_switch_requests where enrollment_id=target_enrollment_id and status in ('awaiting_acceptance','processing','scheduled','review','cancelling')) then raise exception 'A schedule change is already pending.'; end if;
 perform update_enrollment_track_selection_before_review(target_enrollment_id,selected_track_ids);
end $$;
revoke all on function public.update_enrollment_track_selection(uuid,uuid[]) from public,anon;
grant execute on function public.update_enrollment_track_selection(uuid,uuid[]) to authenticated;

do $$ begin
 if to_regprocedure('public.get_notification_counts_before_schedule_changes(text,text)') is null then alter function public.get_notification_counts(text,text) rename to get_notification_counts_before_schedule_changes; end if;
end $$;
create or replace function public.get_notification_counts(p_slug text,p_audience text) returns jsonb language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare result jsonb; extra integer; reviews integer;
begin
 result:=get_notification_counts_before_schedule_changes(p_slug,p_audience);
 if p_audience='student' then
 select count(*) into extra from program_track_switch_requests c join programs p on p.id=c.program_id where p.mosque_id=(select id from mosques where slug=p_slug) and c.status='awaiting_acceptance' and c.recipient_profile_id=auth.uid() and (c.student_profile_id=auth.uid() or exists(select 1 from parent_child_links where mosque_id=p.mosque_id and parent_profile_id=auth.uid() and child_profile_id=c.student_profile_id));
 result:=result||jsonb_build_object('requestCount',coalesce((result->>'requestCount')::integer,0)+extra,'actionRequired',coalesce((result->>'actionRequired')::boolean,false) or extra>0);
 elsif p_audience='teacher' then
 select count(*),count(*) filter(where exists(select 1 from teacher_notification_state s where s.user_id=auth.uid() and s.seen_at is not null and s.notification_key='track-switch:'||c.id::text||':'||c.status||':'||coalesce(to_jsonb(c.requested_at)#>>'{}','')))
 into reviews,extra from program_track_switch_requests c join programs p on p.id=c.program_id
 where p.mosque_id=(select id from mosques where slug=p_slug) and c.status='review' and c.change_details is not null and can_manage_program_enrollments(p.id,auth.uid());
 result:=result||jsonb_build_object('requestCount',coalesce((result->>'requestCount')::integer,0)+extra,'actionRequired',coalesce((result->>'actionRequired')::boolean,false) or reviews>0);
 end if;
 return result;
end $$;
revoke all on function public.get_notification_counts(text,text) from public,anon;
grant execute on function public.get_notification_counts(text,text) to authenticated;
commit;
