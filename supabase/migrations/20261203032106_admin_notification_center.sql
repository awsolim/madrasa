-- Reuse existing operational records and per-user seen state. No duplicate inbox.
create or replace function public.admin_notification_items(p_slug text)
returns table(notification_key text, kind text, program_id uuid, student_id uuid,
  request_id uuid, title text, class_title text, message text, created_at timestamptz,
  needs_action boolean, destination text)
language plpgsql stable security invoker set search_path = public, pg_temp as $$
declare v_mosque uuid;
begin
  if auth.uid() is null then raise exception 'Sign in required.' using errcode = '42501'; end if;
  select m.id into v_mosque from public.mosques m where m.slug = p_slug;
  if v_mosque is null or not coalesce(public.has_mosque_role(v_mosque, array['admin']),false) then
    raise exception 'Masjid admin access required.' using errcode = '42501';
  end if;
  return query
  with classes as materialized (
    select p.id,p.title from public.programs p where p.mosque_id = v_mosque
  ), applications as (
    select r.*, case when r.admission_completed_at is not null then 'enrolled'
      when r.status = 'approved' then 'awaiting' else r.status end as stage,
      coalesce(r.admission_completed_at,r.reviewed_at,r.requested_at) as stamp
    from public.enrollment_requests r join classes p on p.id = r.program_id
  ), finance as (
    -- Signed webhook retries may append the same event more than once. Keep one
    -- invoice event; legacy failure records are grouped by subscription instead.
    select distinct on (e.program_id,e.event_type,
      coalesce(e.metadata->>'stripeInvoiceId',case when e.event_type = 'payment_failed' then e.metadata->>'stripeSubscriptionId' end,e.id::text)) e.*
    from public.program_finance_audit_events e join classes p on p.id = e.program_id
    where e.event_type in ('payment_failed','invoice_paid')
      and (e.created_at >= now() - interval '90 days' or e.event_type = 'payment_failed')
    order by e.program_id,e.event_type,
      coalesce(e.metadata->>'stripeInvoiceId',case when e.event_type = 'payment_failed' then e.metadata->>'stripeSubscriptionId' end,e.id::text),e.created_at desc,e.id desc
  ), items as (
    select 'admin:application:' || r.id || ':' || r.stage || ':' || (to_jsonb(r.stamp)#>>'{}') as key,
      'application'::text as kind,r.program_id,r.student_profile_id as student_id,r.id as request_id,
      coalesce(nullif(s.full_name,''),'Student') as title,p.title as class_title,
      case r.stage when 'pending' then 'Application needs review' when 'awaiting' then 'Awaiting enrollment'
        when 'enrolled' then 'Enrollment completed' when 'waitlisted' then 'Application waitlisted'
        when 'rejected' then 'Application declined' else 'Application ' || replace(r.status,'_',' ') end as message,
      r.stamp as created_at,r.stage in ('pending','awaiting') as needs_action,
      '/admin/programs/' || r.program_id || '/applications?requestId=' || r.id as destination
    from applications r join classes p on p.id = r.program_id left join public.profiles s on s.id = r.student_profile_id
    union all
    select 'admin:withdrawal:' || w.id || ':' || w.status || ':' || (to_jsonb(coalesce(w.reviewed_at,w.requested_at))#>>'{}'),
      'withdrawal',w.program_id,w.student_profile_id,w.id,coalesce(nullif(s.full_name,''),'Student'),p.title,
      case when w.status = 'pending' then 'Withdrawal needs review' else 'Withdrawal ' || replace(w.status,'_',' ') end,
      coalesce(w.reviewed_at,w.requested_at),w.status = 'pending',
      '/admin/programs/' || w.program_id || '/students?view=withdrawals&requestId=' || w.id
    from public.withdrawal_requests w join classes p on p.id = w.program_id left join public.profiles s on s.id = w.student_profile_id
    union all
    select 'admin:instructor:' || e.id,'instructor',e.program_id,e.teacher_profile_id,null::uuid,
      coalesce(nullif(s.full_name,''),'Instructor'),p.title,
      case when e.event_type = 'joined' then 'Instructor joined'
        when to_jsonb(e)->>'departure_kind' = 'removed' then 'Instructor removed' || coalesce(' by ' || nullif(to_jsonb(e)->>'actor_display_name',''),'')
        when to_jsonb(e)->>'departure_kind' = 'resigned' then 'Instructor resigned' else 'Instructor left or was removed' end,
      e.created_at,false,'/admin/programs/' || e.program_id || '/instructors'
    from public.program_instructor_events e join classes p on p.id = e.program_id left join public.profiles s on s.id = e.teacher_profile_id
    union all
    select 'admin:finance:' || e.id,'payment',e.program_id,e.student_profile_id,null::uuid,
      coalesce(nullif(s.full_name,''),'Student'),p.title,
      case when e.event_type = 'payment_failed' then 'Payment failed — check billing' else e.summary end,
      e.created_at,
      e.event_type = 'payment_failed' and exists (
        select 1 from public.program_subscriptions sub where sub.program_id = e.program_id
          and sub.student_profile_id = e.student_profile_id
          and sub.stripe_subscription_id = e.metadata->>'stripeSubscriptionId'
          and sub.status in ('past_due','unpaid','incomplete')
      ) and not exists (
        select 1 from public.program_finance_audit_events settled
        where settled.program_id = e.program_id and settled.event_type = 'invoice_paid'
          and settled.created_at >= e.created_at
          and settled.metadata->>'stripeSubscriptionId' = e.metadata->>'stripeSubscriptionId'
          and (e.metadata->>'stripeInvoiceId' is null or settled.metadata->>'stripeInvoiceId' = e.metadata->>'stripeInvoiceId')
      ),
      '/admin/programs/' || e.program_id || '/finances' || coalesce('?studentId=' || e.student_profile_id,'')
    from finance e join classes p on p.id = e.program_id left join public.profiles s on s.id = e.student_profile_id
    where e.event_type = 'payment_failed' or case when jsonb_typeof(e.metadata->'amountPaidCents') = 'number' then (e.metadata->>'amountPaidCents')::numeric > 0 else false end
  )
  select i.* from items i where i.needs_action or i.created_at >= now() - interval '90 days';
end;
$$;
revoke all on function public.admin_notification_items(text) from public, anon;
grant execute on function public.admin_notification_items(text) to authenticated;

create or replace function public.get_admin_notification_counts(p_slug text)
returns jsonb language sql stable security invoker set search_path = public, pg_temp as $$
  select jsonb_build_object('unreadCount',count(*) filter(where state.seen_at is null),
    'attentionCount',count(*) filter(where items.needs_action))
  from public.admin_notification_items(p_slug) items
  left join public.teacher_notification_state state on state.user_id = auth.uid() and state.notification_key = items.notification_key;
$$;
revoke all on function public.get_admin_notification_counts(text) from public, anon;
grant execute on function public.get_admin_notification_counts(text) to authenticated;

create or replace function public.get_admin_notification_feed(p_slug text, p_filter text default 'attention',
  p_before timestamptz default null, p_before_key text default null, p_limit integer default 30)
returns jsonb language plpgsql stable security invoker set search_path = public, pg_temp as $$
declare v_result jsonb;
begin
  if p_filter not in ('attention','recent') or p_filter is null or p_limit is null or p_limit not between 1 and 50
    or (p_before is null) <> (p_before_key is null) then raise exception 'Invalid feed request.'; end if;
  with page as materialized (
    select i.*, state.seen_at is null as unread
    from public.admin_notification_items(p_slug) i
    left join public.teacher_notification_state state on state.user_id = auth.uid() and state.notification_key = i.notification_key
    where i.needs_action = (p_filter = 'attention')
      and (p_before is null or (i.created_at,i.notification_key) < (p_before,p_before_key))
    order by i.created_at desc,i.notification_key desc limit p_limit + 1
  ), visible as (
    select * from page order by created_at desc,notification_key desc limit p_limit
  ) select jsonb_build_object('items',coalesce((select jsonb_agg(jsonb_build_object(
    'key',v.notification_key,'kind',v.kind,'programId',v.program_id,'studentId',v.student_id,
    'requestId',v.request_id,'title',v.title,'classTitle',v.class_title,'message',v.message,
    'createdAt',v.created_at,'needsAction',v.needs_action,'destination',v.destination,'unread',v.unread
  ) order by v.created_at desc,v.notification_key desc) from visible v),'[]'::jsonb),
    'hasMore',(select count(*) > p_limit from page),
    'nextCursor',(select jsonb_build_object('createdAt',v.created_at,'key',v.notification_key) from visible v order by v.created_at,v.notification_key limit 1)
  ) into v_result;
  return v_result;
end;
$$;
revoke all on function public.get_admin_notification_feed(text,text,timestamptz,text,integer) from public, anon;
grant execute on function public.get_admin_notification_feed(text,text,timestamptz,text,integer) to authenticated;
