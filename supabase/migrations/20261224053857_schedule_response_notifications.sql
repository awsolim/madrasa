-- Version matches the migration recorded by Supabase when applied.
begin;

alter table public.program_track_switch_requests add column if not exists staff_response_notified_key text;
alter table public.program_track_switch_requests add column if not exists staff_response_deliveries jsonb not null default '{}'::jsonb;
alter table public.program_track_switch_requests add column if not exists staff_response_lease_until timestamptz;

-- Older family clients may insert a plain schedule request. They must not be
-- able to pre-populate delivery receipts or suppress a future staff response.
create or replace function public.guard_schedule_response_delivery_state() returns trigger
language plpgsql security invoker set search_path=public,pg_temp as $$
begin
 if current_user in ('anon','authenticated') then
  if tg_op='INSERT' then
   if new.staff_response_notified_key is not null or new.staff_response_deliveries is distinct from '{}'::jsonb or new.staff_response_lease_until is not null then
    raise exception 'Notification delivery is managed by the server.' using errcode='42501';
   end if;
  elsif (new.staff_response_notified_key,new.staff_response_deliveries,new.staff_response_lease_until) is distinct from (old.staff_response_notified_key,old.staff_response_deliveries,old.staff_response_lease_until) then
   raise exception 'Notification delivery is managed by the server.' using errcode='42501';
  end if;
 end if;
 return new;
end $$;
revoke all on function public.guard_schedule_response_delivery_state() from public,anon,authenticated;
create or replace trigger guard_schedule_response_delivery_state before insert or update on public.program_track_switch_requests
 for each row execute function public.guard_schedule_response_delivery_state();

create or replace function public.schedule_response_outcome(c public.program_track_switch_requests)
returns text language sql immutable set search_path=public,pg_temp as $$
 select case when c.change_details is null then null
  when c.status='review' or (c.status='processing' and nullif(c.change_details->>'error','') is not null) then 'review'
  when c.status='declined' then 'declined'
  when c.status='applied' or (c.status='scheduled' and c.change_details->>'attendanceAppliedAt' is not null) then 'switched' end;
$$;
revoke all on function public.schedule_response_outcome(public.program_track_switch_requests) from public,anon;
grant execute on function public.schedule_response_outcome(public.program_track_switch_requests) to authenticated,service_role;

-- The feed derives from the real operation and enrollment, not a duplicate inbox.
create or replace function public.schedule_response_items(p_slug text)
returns table(notification_key text,kind text,program_id uuid,student_id uuid,request_id uuid,
 title text,class_title text,message text,created_at timestamptz,needs_action boolean,destination text)
language sql stable security invoker set search_path=public,pg_temp as $$
 with responses as (
  select c.*,p.title class_title,p.schedule_timezone,public.schedule_response_outcome(c) outcome,
   coalesce(nullif(c.change_details->>'studentName',''),'Student') student_name,
   coalesce((c.change_details->>'attendanceOnAcceptance')::boolean,false) both_days,
   coalesce(public.has_mosque_role(p.mosque_id,array['admin']),false) admin,
   e.status='active' and not exists(
    select 1 from public.program_track_switch_requests later where later.enrollment_id=c.enrollment_id
     and later.id<>c.id and later.status in ('scheduled','applied')
     and later.change_details->>'attendanceAppliedAt' is not null
     and (later.change_details->>'attendanceAppliedAt')::timestamptz>coalesce(c.decided_at,c.requested_at)
   ) unresolved
  from public.program_track_switch_requests c
  join public.programs p on p.id=c.program_id join public.mosques m on m.id=p.mosque_id
  join public.enrollments e on e.id=c.enrollment_id
  where m.slug=p_slug and auth.uid() is not null and (
   public.has_mosque_role(p.mosque_id,array['admin']) or
   coalesce(p.director_profile_id,p.teacher_profile_id)=auth.uid() or exists(
    select 1 from public.program_teachers t where t.program_id=p.id and t.teacher_profile_id=auth.uid() and t.role='director'))
 ), items as (
 select 'schedule-response:'||c.id||':'||c.outcome notification_key,'schedule'::text kind,c.program_id,c.student_profile_id student_id,c.id request_id,
  case c.outcome when 'switched' then c.student_name||case when c.both_days then ' has switched to both days' else ' has switched schedules' end
   when 'declined' then c.student_name||case when c.both_days then ' won’t continue on both days' else ' declined the schedule change' end
   else c.student_name||'’s schedule change needs review' end title,
  c.class_title,
  case c.outcome when 'switched' then case when c.both_days then 'Saturday and Sunday attendance is now active. ' else 'The new schedule is active. ' end||
    case when c.both_days and coalesce((c.change_details->>'priceChanged')::boolean,false) then
     'Monthly tuition will change to $'||to_char((c.change_details->>'amountCents')::numeric/100,'FM999999990.00')||' on '||to_char(c.effective_at at time zone coalesce(c.schedule_timezone,'UTC'),'FMMonth FMDD, YYYY')||'.'
     else 'Tuition is unchanged.' end
   when 'declined' then case when not c.both_days then 'The current schedule and billing are unchanged.' when c.unresolved then 'Contact the family to arrange withdrawal and stop future billing. Enrollment and billing are still active.' else 'Departure or a later schedule change has resolved this response.' end
   else case when c.unresolved then 'The change could not be completed. Review the schedule change in the student’s file before taking further action.' else 'This enrollment is no longer active.' end end message,
  coalesce(case when c.outcome='review' then (c.change_details->>'errorAt')::timestamptz when c.outcome='switched' then (c.change_details->>'attendanceAppliedAt')::timestamptz end,c.decided_at,c.requested_at) created_at,
  c.unresolved and (c.outcome='review' or (c.outcome='declined' and c.both_days)) needs_action,
  case when c.admin then '/admin/programs/' else '/teacher/classes/' end||c.program_id||'/finances?studentId='||c.student_profile_id||case when c.outcome='review' then '&scheduleChangeId='||c.id else '' end||'&from=schedule-response&scheduleResponse='||c.outcome destination
 from responses c where c.outcome is not null
 ) select i.* from items i where i.needs_action or i.created_at>=now()-interval '90 days';
$$;
revoke all on function public.schedule_response_items(text) from public,anon;
grant execute on function public.schedule_response_items(text) to authenticated;

do $$ begin
 if to_regprocedure('public.admin_notification_items_before_schedule_responses(text)') is null then
  alter function public.admin_notification_items(text) rename to admin_notification_items_before_schedule_responses;
 end if;
 if to_regprocedure('public.get_teacher_inbox_snapshot_before_schedule_responses(text,uuid)') is null then
  alter function public.get_teacher_inbox_snapshot(text,uuid) rename to get_teacher_inbox_snapshot_before_schedule_responses;
 end if;
 if to_regprocedure('public.get_notification_counts_before_schedule_responses(text,text)') is null then
  alter function public.get_notification_counts(text,text) rename to get_notification_counts_before_schedule_responses;
 end if;
end $$;

create or replace function public.admin_notification_items(p_slug text)
returns table(notification_key text,kind text,program_id uuid,student_id uuid,request_id uuid,title text,class_title text,message text,created_at timestamptz,needs_action boolean,destination text)
language plpgsql stable security invoker set search_path=public,pg_temp as $$
begin
 -- Keep the original explicit admin authorization before adding response rows.
 return query select * from public.admin_notification_items_before_schedule_responses(p_slug);
 return query select * from public.schedule_response_items(p_slug);
end $$;
revoke all on function public.admin_notification_items(text) from public,anon;
grant execute on function public.admin_notification_items(text) to authenticated;

create or replace function public.get_teacher_inbox_snapshot(p_slug text,p_selected_program_id uuid default null)
returns jsonb language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare result jsonb;
begin
 result:=public.get_teacher_inbox_snapshot_before_schedule_responses(p_slug,p_selected_program_id);
 return result||jsonb_build_object('scheduleResponseItems',coalesce((select jsonb_agg(jsonb_build_object(
  'key',i.notification_key,'kind',i.kind,'programId',i.program_id,'studentId',i.student_id,'requestId',i.request_id,
  'title',i.title,'classTitle',i.class_title,'message',i.message,'createdAt',i.created_at,'needsAction',i.needs_action,'destination',i.destination
 )) from public.schedule_response_items(p_slug) i),'[]'::jsonb));
end $$;
revoke all on function public.get_teacher_inbox_snapshot(text,uuid) from public,anon;
grant execute on function public.get_teacher_inbox_snapshot(text,uuid) to authenticated;

create or replace function public.get_notification_counts(p_slug text,p_audience text)
returns jsonb language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare result jsonb; old_count integer; response_count integer; action boolean;
begin
 result:=public.get_notification_counts_before_schedule_responses(p_slug,p_audience);
 if p_audience<>'teacher' then return result; end if;
 result:=public.get_notification_counts_before_schedule_changes(p_slug,p_audience);
 -- Replace the old generic reviewed-switch counts with the same outcome keys as
 -- the inbox. Legacy requests, family badges and other notification types stay intact.
 select count(*) filter(where not exists(select 1 from public.teacher_notification_state s where s.user_id=auth.uid() and s.seen_at is not null and s.notification_key='track-switch:'||c.id||':'||c.status||':'||(to_jsonb(c.requested_at)#>>'{}')))
 into old_count
 from public.program_track_switch_requests c join public.programs p on p.id=c.program_id join public.mosques m on m.id=p.mosque_id
 where m.slug=p_slug and p.is_active and c.change_details is not null and (
  coalesce(p.director_profile_id,p.teacher_profile_id)=auth.uid() or exists(select 1 from public.program_teachers t where t.program_id=p.id and t.teacher_profile_id=auth.uid() and t.role='director'));
 select count(*),coalesce(bool_or(i.needs_action),false) into response_count,action
 from public.schedule_response_items(p_slug) i where i.needs_action or not exists(
  select 1 from public.teacher_notification_state s where s.user_id=auth.uid() and s.notification_key=i.notification_key and (s.seen_at is not null or s.dismissed_at is not null));
 return result||jsonb_build_object('requestCount',greatest(0,coalesce((result->>'requestCount')::integer,0)-old_count)+response_count,
  'actionRequired',coalesce((result->>'actionRequired')::boolean,false) or action);
end $$;
revoke all on function public.get_notification_counts(text,text) from public,anon;
grant execute on function public.get_notification_counts(text,text) to authenticated;

-- Service-only bounded queue and compare-and-set receipt; no enrollment, Stripe,
-- payment or family-notification fields are changed by notification delivery.
create or replace function public.schedule_response_delivery_queue() returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select coalesce(jsonb_agg(jsonb_build_object('key',q.key,'outcome',q.outcome,'change',q.change)),'[]'::jsonb) from (
  select 'schedule-response:'||c.id||':'||public.schedule_response_outcome(c) key,public.schedule_response_outcome(c) outcome,to_jsonb(c) change
  from public.program_track_switch_requests c join public.enrollments e on e.id=c.enrollment_id
  where public.schedule_response_outcome(c) is not null
   and c.staff_response_notified_key is distinct from 'schedule-response:'||c.id||':'||public.schedule_response_outcome(c)
   and (c.staff_response_lease_until is null or c.staff_response_lease_until<now())
   and (public.schedule_response_outcome(c)='switched' or e.status='active')
   and not exists(select 1 from public.program_track_switch_requests later where later.enrollment_id=c.enrollment_id and later.id<>c.id and later.status in ('scheduled','applied') and later.change_details->>'attendanceAppliedAt' is not null and (later.change_details->>'attendanceAppliedAt')::timestamptz>coalesce(c.decided_at,c.requested_at))
  order by coalesce(c.decided_at,c.requested_at) limit 2
 ) q;
$$;
create or replace function public.mark_schedule_response_notified(p_id uuid,p_key text) returns boolean
language plpgsql security invoker set search_path=public,pg_temp as $$
declare n integer;
begin
 update public.program_track_switch_requests c set staff_response_notified_key=p_key,staff_response_lease_until=null
 where c.id=p_id and p_key='schedule-response:'||c.id||':'||public.schedule_response_outcome(c) and c.staff_response_notified_key is distinct from p_key;
 get diagnostics n=row_count; return n=1;
end $$;
create or replace function public.claim_schedule_response(p_id uuid,p_key text) returns boolean
language plpgsql security invoker set search_path=public,pg_temp as $$
declare n integer;
begin
 update public.program_track_switch_requests c set staff_response_lease_until=now()+interval '5 minutes'
 where c.id=p_id and p_key='schedule-response:'||c.id||':'||public.schedule_response_outcome(c)
  and c.staff_response_notified_key is distinct from p_key and (c.staff_response_lease_until is null or c.staff_response_lease_until<now());
 get diagnostics n=row_count; return n=1;
end $$;
create or replace function public.record_schedule_response_delivery(p_id uuid,p_key text,p_profile uuid) returns boolean
language plpgsql security invoker set search_path=public,pg_temp as $$
declare n integer;
begin
 update public.program_track_switch_requests c set staff_response_deliveries=jsonb_set(
  c.staff_response_deliveries||jsonb_build_object(p_key,coalesce(c.staff_response_deliveries->p_key,'{}'::jsonb)),array[p_key,p_profile::text],'true'::jsonb)
 where c.id=p_id and p_key='schedule-response:'||c.id||':'||public.schedule_response_outcome(c);
 get diagnostics n=row_count; return n=1;
end $$;
revoke all on function public.schedule_response_delivery_queue() from public,anon,authenticated;
revoke all on function public.mark_schedule_response_notified(uuid,text) from public,anon,authenticated;
revoke all on function public.claim_schedule_response(uuid,text) from public,anon,authenticated;
revoke all on function public.record_schedule_response_delivery(uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.schedule_response_delivery_queue() to service_role;
grant execute on function public.mark_schedule_response_notified(uuid,text) to service_role;
grant execute on function public.claim_schedule_response(uuid,text) to service_role;
grant execute on function public.record_schedule_response_delivery(uuid,text,uuid) to service_role;

commit;
