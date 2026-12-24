begin;
-- A required section restricts future admissions; legacy sections and rosters
-- remain intact. Nothing is enabled for any production class by this migration.
alter table public.programs add column if not exists required_program_track_id uuid references public.program_tracks(id);
alter table public.programs add column if not exists track_transition_month text check(track_transition_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');
alter table public.programs add column if not exists track_transition_price_cents integer check(track_transition_price_cents between 0 and 1000000);

create or replace function public.section_transition_ready() returns integer language sql security invoker set search_path=public,pg_temp as $$select 2$$;
revoke all on function public.section_transition_ready() from public,anon,authenticated;
grant execute on function public.section_transition_ready() to service_role;

create or replace function public.guard_required_class_section() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare p programs; r enrollment_requests; e enrollments; target uuid; start_month text; accept_before timestamptz;
begin
 if tg_table_name='programs' then
   if (new.required_program_track_id,new.track_transition_month,new.track_transition_price_cents) is not distinct from (old.required_program_track_id,old.track_transition_month,old.track_transition_price_cents) then return new; end if;
   if current_setting('role',true) in ('anon','authenticated') then raise exception 'Use the reviewed section-transition setup.'; end if;
   if new.required_program_track_id is null then raise exception 'Required section changes need individual review.'; end if;
   if not exists(select 1 from program_tracks where id=new.required_program_track_id and program_id=new.id and is_active) then raise exception 'Choose an active section belonging to this class.'; end if;
   if exists(select 1 from program_track_switch_requests where program_id=new.id and status in ('pending','awaiting_acceptance','processing','scheduled','cancelling','review')) then raise exception 'Resolve existing schedule proposals before changing the transition setup.'; end if;
   if exists(select 1 from enrollment_requests er where er.program_id=new.id and er.status='approved' and er.admission_completed_at is null and (er.program_track_id is distinct from new.required_program_track_id or exists(select 1 from enrollment_request_tracks rt where rt.enrollment_request_id=er.id and rt.program_track_id<>new.required_program_track_id))) then raise exception 'Cancel or revise outstanding one-day approvals and their checkout links before enabling this policy.'; end if;
   if exists(select 1 from program_payment_terms t left join enrollment_requests er on er.id=t.enrollment_request_id where t.program_id=new.id and t.status='checkout_pending' and (er.id is null or er.program_track_id is distinct from new.required_program_track_id or exists(select 1 from enrollment_request_tracks rt where rt.enrollment_request_id=er.id and rt.program_track_id<>new.required_program_track_id))) then raise exception 'An unfinished checkout on an obsolete schedule needs review before setup.'; end if;
   return new;
 elsif tg_table_name='program_tracks' then
   select * into p from programs where required_program_track_id=old.id;
   if p.id is not null and (tg_op='DELETE' or not new.is_active or new.program_id<>old.program_id) then raise exception 'The required section cannot be removed or disabled.'; end if;
   if tg_op='DELETE' then return old; end if; return new;
 elsif tg_table_name='enrollment_requests' then
   select * into p from programs where id=new.program_id for update;
   target:=p.required_program_track_id;
   if target is null then return new; end if;
   if tg_op='UPDATE' and new.program_id=old.program_id and new.program_track_id is not distinct from old.program_track_id and not(new.status='approved' and old.status<>'approved') then return new; end if;
   if new.status in ('pending','waitlisted','approved') and new.program_track_id is distinct from target then raise exception 'Only the current required schedule is available. Review this application before continuing.'; end if;
   if new.status='approved' and exists(select 1 from enrollment_request_tracks rt where rt.enrollment_request_id=new.id and rt.program_track_id<>target) then raise exception 'The application still includes an obsolete schedule. Review its selected sections before approval.'; end if;
 elsif tg_table_name='enrollment_request_tracks' then
   select * into r from enrollment_requests where id=new.enrollment_request_id;
   select * into p from programs where id=r.program_id for update;
   if p.required_program_track_id is not null and new.program_track_id<>p.required_program_track_id then raise exception 'This schedule is no longer available for registration.'; end if;
 elsif tg_table_name='enrollments' then
   select * into p from programs where id=new.program_id for update;
   if p.required_program_track_id is null or new.status<>'active' then return new; end if;
   if tg_op='UPDATE' and old.status='active' and old.program_id=new.program_id and old.program_track_id is not distinct from new.program_track_id then return new; end if;
   if new.program_track_id is distinct from p.required_program_track_id then raise exception 'Only the current required schedule is available for enrollment.'; end if;
 elsif tg_table_name='enrollment_tracks' then
   select * into e from enrollments where id=new.enrollment_id;
   select * into p from programs where id=e.program_id for update;
   if e.status='active' and p.required_program_track_id is not null and new.program_track_id<>p.required_program_track_id then raise exception 'This schedule is no longer available for enrollment.'; end if;
 elsif tg_table_name='program_track_switch_requests' then
   select * into p from programs where id=new.program_id for update;
   if p.required_program_track_id is null then return new; end if;
   if tg_op='UPDATE' and new.status in ('declined','rejected','cancelled','cancelling') then return new; end if;
   if new.to_track_ids is distinct from array[p.required_program_track_id] then raise exception 'Choose the current required schedule.'; end if;
   if new.change_details->>'transitionMonth' is not null then
     start_month:=new.change_details->>'transitionMonth';
     if start_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' or (coalesce((new.change_details->>'attendanceOnAcceptance')::boolean,false) and start_month>p.track_transition_month) or (not coalesce((new.change_details->>'attendanceOnAcceptance')::boolean,false) and start_month not in (p.track_transition_month,to_char((p.track_transition_month||'-01')::date-interval '1 month','YYYY-MM'))) then raise exception 'Choose an available start month before the transition deadline.'; end if;
     if new.change_details->>'transitionDeadlineMonth' is distinct from p.track_transition_month then raise exception 'The transition deadline changed. Review this request again.'; end if;
     accept_before:=(case when coalesce((new.change_details->>'attendanceOnAcceptance')::boolean,false) then p.track_transition_month else start_month end||'-01')::timestamp at time zone coalesce(p.schedule_timezone,'UTC');
     if (new.change_details->>'acceptBefore') is null or (new.change_details->>'acceptBefore')::timestamptz is distinct from accept_before or to_char(new.effective_at at time zone coalesce(p.schedule_timezone,'UTC'),'YYYY-MM-DD')<>start_month||'-01' then raise exception 'The start date and confirmation deadline need review.'; end if;
     if tg_op='INSERT' and accept_before<=now() then raise exception 'This start month has passed. Review a new request.'; end if;
     if tg_op='UPDATE' and old.status='awaiting_acceptance' and new.status='processing' and accept_before<=now() then raise exception 'The confirmation deadline passed. Ask the class team for a new request.'; end if;
   end if;
   if new.change_details is not null and not coalesce((coalesce(new.change_details->'snapshot'->'tracks','[]'::jsonb)=jsonb_build_array(p.required_program_track_id::text) or (coalesce(new.change_details->'snapshot'->'tracks','[]'::jsonb)='[]'::jsonb and new.change_details->'snapshot'->>'primaryTrack'=p.required_program_track_id::text)),false) then
     if coalesce((new.change_details->>'requiresAcceptance')::boolean,false) is distinct from true then raise exception 'The family must accept this schedule transition.'; end if;
     if new.status in ('processing','scheduled','applied') and (new.decided_by is distinct from new.recipient_profile_id or new.decided_at is null) then raise exception 'Family acceptance has not been recorded.'; end if;
   end if;
 end if;
 return new;
end $$;
revoke all on function public.guard_required_class_section() from public,anon,authenticated;
grant execute on function public.guard_required_class_section() to service_role;
create trigger required_section_policy_guard before update on public.programs for each row execute function public.guard_required_class_section();
create trigger required_section_track_guard before update or delete on public.program_tracks for each row execute function public.guard_required_class_section();
create trigger required_section_request_guard before insert or update on public.enrollment_requests for each row execute function public.guard_required_class_section();
create trigger required_section_request_link_guard before insert or update on public.enrollment_request_tracks for each row execute function public.guard_required_class_section();
create trigger required_section_enrollment_guard before insert or update on public.enrollments for each row execute function public.guard_required_class_section();
create trigger required_section_enrollment_link_guard before insert or update on public.enrollment_tracks for each row execute function public.guard_required_class_section();
create trigger required_section_change_guard before insert or update on public.program_track_switch_requests for each row execute function public.guard_required_class_section();

create or replace function public.configure_section_transition(p_program uuid,p_actor uuid,p_track uuid,p_month text,p_price integer) returns void
language plpgsql security invoker set search_path=public,pg_temp as $$
declare p programs;
begin
 select * into p from programs where id=p_program for update;
 if p.id is null or can_manage_program(p.id,p_actor) is distinct from true or (p.is_paid and can_manage_program_finances(p.id,p_actor) is distinct from true) then raise exception 'Director or administrator access required.'; end if;
 if p.publication_status<>'published' or p.lifecycle_status not in ('active','upcoming') or p.lifecycle_operation_id is not null or p.access_ends_at is not null then raise exception 'This class is not available for a schedule transition.'; end if;
 if p_track is null or p_month is null or p_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' or p_month<=to_char(now() at time zone coalesce(p.schedule_timezone,'UTC'),'YYYY-MM') then raise exception 'Choose a required section and future transition month.'; end if;
 if p_price is null or p_price<0 or p_price>1000000 or (p.is_paid and p_price<50) then raise exception 'Enter a valid proposed monthly price.'; end if;
 if p.is_paid and (p.monthly_billing_anchor<>'first_of_month' or p.offers_monthly_payment is false) then raise exception 'Review this payment plan before configuring a calendar-month transition.'; end if;
 if p.track_selection_mode in ('exact','minimum') and p.track_selection_count>1 then raise exception 'Review the section-selection rules before requiring one section.'; end if;
 if p.end_date is not null and (p_month||'-01')::date>p.end_date then raise exception 'The transition starts after this class ends.'; end if;
 update programs set required_program_track_id=p_track,track_transition_month=p_month,track_transition_price_cents=p_price,updated_at=now() where id=p.id;
end $$;
revoke all on function public.configure_section_transition(uuid,uuid,uuid,text,integer) from public,anon,authenticated;
grant execute on function public.configure_section_transition(uuid,uuid,uuid,text,integer) to service_role;

alter function public.check_schedule_section_space(uuid,uuid,uuid[]) rename to check_schedule_section_space_before_required_section;
revoke all on function public.check_schedule_section_space_before_required_section(uuid,uuid,uuid[]) from public,anon,authenticated;
grant execute on function public.check_schedule_section_space_before_required_section(uuid,uuid,uuid[]) to service_role;
create or replace function public.check_schedule_section_space(p_program uuid,p_student uuid,p_tracks uuid[]) returns void language plpgsql security invoker set search_path=public,pg_temp as $$
declare required uuid;
begin
 select required_program_track_id into required from programs where id=p_program for update;
 if required is not null and p_tracks is distinct from array[required] then raise exception 'This schedule is no longer available. Ask the teacher to review the registration.'; end if;
 perform check_schedule_section_space_before_required_section(p_program,p_student,p_tracks);
end $$;
revoke all on function public.check_schedule_section_space(uuid,uuid,uuid[]) from public,anon,authenticated;
grant execute on function public.check_schedule_section_space(uuid,uuid,uuid[]) to service_role;

-- Include policy in immutable proposal snapshots so later setup changes cannot
-- silently rewrite a family's agreement.
alter function public.schedule_change_snapshot(uuid) rename to schedule_change_snapshot_before_required_section;
revoke all on function public.schedule_change_snapshot_before_required_section(uuid) from public,anon,authenticated;
grant execute on function public.schedule_change_snapshot_before_required_section(uuid) to service_role;
create or replace function public.schedule_change_snapshot(p_enrollment_id uuid) returns jsonb language sql stable security invoker set search_path=public,pg_temp as $$
 select schedule_change_snapshot_before_required_section(p_enrollment_id)||case when p.required_program_track_id is null then '{}'::jsonb else jsonb_build_object('sectionPolicy',jsonb_build_object('trackId',p.required_program_track_id,'month',p.track_transition_month,'price',p.track_transition_price_cents)) end from enrollments e join programs p on p.id=e.program_id where e.id=p_enrollment_id;
$$;
revoke all on function public.schedule_change_snapshot(uuid) from public,anon,authenticated;
grant execute on function public.schedule_change_snapshot(uuid) to service_role;

create or replace function public.immediate_transition_ready() returns integer language sql security invoker set search_path=public,pg_temp as $$select 1$$;
revoke all on function public.immediate_transition_ready() from public,anon,authenticated;
grant execute on function public.immediate_transition_ready() to service_role;

-- The family's exact next-renewal quote is checked again under the class lock.
-- Acceptance may happen in a later month than the original message, but must
-- never backdate a fee or silently accept a date different from the page shown.
create or replace function public.accept_immediate_transition(p_id uuid,p_actor uuid,p_billing_at timestamptz) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare c program_track_switch_requests; p programs; fresh jsonb; next_month text; expected timestamptz; renewal timestamptz;
begin
 select * into c from program_track_switch_requests where id=p_id;
 select * into p from programs where id=c.program_id for update;
 select * into c from program_track_switch_requests where id=p_id for update;
 if c.id is null or coalesce((c.change_details->>'attendanceOnAcceptance')::boolean,false) is distinct from true then raise exception 'This is not an immediate attendance transition.'; end if;
 if c.recipient_profile_id<>p_actor or (p_actor<>c.student_profile_id and not exists(select 1 from parent_child_links where mosque_id=p.mosque_id and child_profile_id=c.student_profile_id and parent_profile_id=p_actor)) then raise exception 'This change is not addressed to you.'; end if;
 if c.status<>'awaiting_acceptance' then return to_jsonb(c); end if;
 if p.required_program_track_id is null or c.to_track_ids is distinct from array[p.required_program_track_id] or p.track_transition_month is distinct from c.change_details->>'transitionDeadlineMonth' or p.lifecycle_operation_id is not null or p.access_ends_at is not null or p.lifecycle_status not in ('active','upcoming') then raise exception 'The class or required schedule changed. Contact the class team.'; end if;
 if now()>=(p.track_transition_month||'-01')::timestamp at time zone coalesce(p.schedule_timezone,'UTC') then raise exception 'The transition deadline has passed. Contact the class team.'; end if;
 fresh:=schedule_change_snapshot(c.enrollment_id);
 if fresh->>'status'<>'active' or (fresh-'subscriptionStatus') is distinct from ((c.change_details->'snapshot')-'subscriptionStatus') then raise exception 'The enrollment or payment terms changed. Ask the class team to review this request.'; end if;
 if coalesce((c.change_details->>'priceChanged')::boolean,false) and coalesce(fresh->>'subscriptionStatus','') not in ('active','trialing') then raise exception 'Resolve the current subscription issue before confirming the new schedule.'; end if;
 next_month:=to_char(date_trunc('month',now() at time zone coalesce(p.schedule_timezone,'UTC'))+interval '1 month','YYYY-MM');
 if coalesce((c.change_details->>'priceChanged')::boolean,false) then
   renewal:=(c.change_details->>'renewalAt')::timestamptz;
   if renewal is null or extract(day from renewal at time zone 'UTC')<>1 then raise exception 'The billing anchor needs review.'; end if;
   expected:=((next_month||'-01')::date+(renewal at time zone 'UTC')::time) at time zone 'UTC';
 else expected:=(next_month||'-01')::timestamp at time zone coalesce(p.schedule_timezone,'UTC'); end if;
 if p_billing_at is null or expected is distinct from p_billing_at then raise exception 'The billing date changed. Reload the terms before confirming.'; end if;
 perform check_schedule_section_space(p.id,c.student_profile_id,c.to_track_ids);
 update program_track_switch_requests set status='processing',effective_at=expected,decided_by=p_actor,decided_at=now(),notifications_sent_at=null,
 change_details=change_details||jsonb_build_object('originalSnapshot',change_details->'snapshot','snapshot',fresh,'transitionMonth',next_month) where id=c.id returning * into c;
 return to_jsonb(c);
end $$;
revoke all on function public.accept_immediate_transition(uuid,uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.accept_immediate_transition(uuid,uuid,timestamptz) to service_role;

-- Attendance is changed as soon as the accepted future billing arrangement is
-- configured. Its new snapshot lets the normal renewal finalizer update price
-- later without mistaking our own attendance update for an unrelated edit.
create or replace function public.apply_transition_attendance(p_id uuid) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare c program_track_switch_requests; p programs; e enrollments; fresh jsonb;
begin
 select * into c from program_track_switch_requests where id=p_id;
 select * into p from programs where id=c.program_id for update;
 select * into c from program_track_switch_requests where id=p_id for update;
 if c.change_details->>'attendanceAppliedAt' is not null then return c.change_details; end if;
 if c.status not in ('processing','scheduled') or c.decided_by is distinct from c.recipient_profile_id or c.decided_at is null or coalesce((c.change_details->>'attendanceOnAcceptance')::boolean,false) is distinct from true then raise exception 'Family confirmation is required before attendance changes.'; end if;
 if coalesce((c.change_details->>'priceChanged')::boolean,false) and coalesce((c.change_details->>'configured')::boolean,false) is distinct from true then raise exception 'Confirm the future billing arrangement before moving attendance.'; end if;
 select * into e from enrollments where id=c.enrollment_id for update;
 fresh:=schedule_change_snapshot(e.id);
 if e.status<>'active' or p.lifecycle_operation_id is not null or p.access_ends_at is not null or p.lifecycle_status not in ('active','upcoming') or (fresh-array['subscriptionStatus','priceId']) is distinct from ((c.change_details->'snapshot')-array['subscriptionStatus','priceId']) or (fresh->>'priceId' is distinct from c.change_details->'snapshot'->>'priceId' and fresh->>'priceId' is distinct from c.change_details->>'newPriceId') then raise exception 'The enrollment changed. Review attendance and billing before continuing.'; end if;
 perform check_schedule_section_space(p.id,e.student_profile_id,c.to_track_ids);
 delete from enrollment_tracks where enrollment_id=e.id;
 insert into enrollment_tracks(enrollment_id,program_track_id) select e.id,unnest(c.to_track_ids);
 update enrollments set program_track_id=c.to_track_ids[1] where id=e.id;
 fresh:=schedule_change_snapshot(e.id);
 update program_track_switch_requests set change_details=change_details||jsonb_build_object('attendanceAppliedAt',now(),'snapshot',fresh),status=case when coalesce((change_details->>'priceChanged')::boolean,false) then 'scheduled' else 'applied' end,notifications_sent_at=null where id=c.id returning * into c;
 insert into program_finance_audit_events(program_id,student_profile_id,actor_profile_id,event_type,summary,metadata) values(c.program_id,c.student_profile_id,c.decided_by,'transition_attendance_started','Required schedule confirmed; attendance starts immediately.',jsonb_build_object('changeId',c.id,'trackIds',c.to_track_ids,'billingStartsAt',c.effective_at));
 return c.change_details;
end $$;
revoke all on function public.apply_transition_attendance(uuid) from public,anon,authenticated;
grant execute on function public.apply_transition_attendance(uuid) to service_role;
commit;
