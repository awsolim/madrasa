-- Keep the four-argument RPC for older clients. The month-aware overload uses
-- local calendar boundaries before counting or paginating payments and refunds.
create or replace function public.get_program_finance_transactions(
  p_program_id uuid, p_search text, p_offset integer, p_limit integer, p_month date
)
returns jsonb language plpgsql stable security invoker
set search_path = public, pg_temp as $$
declare v_result jsonb; v_timezone text; v_start timestamptz; v_end timestamptz;
begin
  if not coalesce(public.can_manage_program_finances(p_program_id, auth.uid()), false) then
    raise exception 'Finance access required.' using errcode = '42501';
  end if;
  if p_month is not null and extract(day from p_month) <> 1 then
    raise exception 'Choose the first day of a calendar month.' using errcode = '22023';
  end if;
  select coalesce(schedule_timezone,'America/Edmonton') into v_timezone from public.programs where id = p_program_id;
  v_start := p_month::timestamp at time zone v_timezone;
  v_end := (p_month + interval '1 month')::timestamp at time zone v_timezone;
  with refunds as (
    select distinct on (coalesce(metadata->>'stripeRefundId', id::text))
      id, student_profile_id, created_at, metadata
    from public.program_finance_audit_events
    where program_id = p_program_id and event_type in ('payment_refund_issued', 'withdrawal_refund_issued')
      and student_profile_id is not null
      and case when metadata->>'amountCents' ~ '^[0-9]+([.][0-9]+)?$'
        then (metadata->>'amountCents')::numeric > 0 else false end
    order by coalesce(metadata->>'stripeRefundId', id::text), created_at desc, id
  ), entries as (
    select id::text, student_profile_id, parent_profile_id, amount_cents::numeric, currency, paid_at
    from public.program_payments where program_id = p_program_id
    union all
    select 'refund:' || r.id::text, r.student_profile_id, payment.parent_profile_id, -(r.metadata->>'amountCents')::numeric,
      coalesce(r.metadata->>'currency', payment.currency, 'cad'), r.created_at
    from refunds r left join public.program_payments payment on payment.id::text = r.metadata->>'programPaymentId' and payment.program_id = p_program_id
  ), dated as (
    select * from entries where p_month is null or (paid_at >= v_start and paid_at < v_end)
  ), named as (
    select e.*, coalesce(student.full_name, 'Student') as student_name, parent.full_name as parent_name
    from dated e left join public.profiles student on student.id = e.student_profile_id
    left join lateral (
      select p.full_name from public.parent_child_links l join public.profiles p on p.id = l.parent_profile_id
      where l.child_profile_id = e.student_profile_id and l.mosque_id = (select mosque_id from public.programs where id = p_program_id)
      order by (l.parent_profile_id = e.parent_profile_id) desc nulls last, l.parent_profile_id limit 1
    ) parent on true
  ), filtered as materialized (
    select * from named where nullif(trim(p_search), '') is null
      or strpos(lower(student_name || ' ' || coalesce(parent_name, '') || ' ' || amount_cents::text || ' ' || paid_at::text
        || case when amount_cents < 0 then ' refund' else ' payment' end), lower(trim(p_search))) > 0
  ), page as (
    select * from filtered order by paid_at desc, id desc
    offset greatest(coalesce(p_offset, 0), 0) limit greatest(1, least(coalesce(p_limit, 50), 100))
  )
  select jsonb_build_object(
    'month', to_char(p_month,'YYYY-MM'),
    'total', (select count(*) from filtered),
    'entries', coalesce((select jsonb_agg(jsonb_build_object(
      'id', id, 'studentProfileId', student_profile_id, 'studentName', student_name, 'parentName', parent_name,
      'amountCents', amount_cents, 'currency', currency, 'paidAt', paid_at
    ) order by paid_at desc, id desc) from page), '[]'::jsonb)
  ) into v_result;
  return v_result;
end;
$$;
revoke all on function public.get_program_finance_transactions(uuid,text,integer,integer,date) from public, anon;
grant execute on function public.get_program_finance_transactions(uuid,text,integer,integer,date) to authenticated;

create or replace function public.get_program_finance_transactions(
  p_program_id uuid, p_search text default '', p_offset integer default 0, p_limit integer default 50
)
returns jsonb language sql stable security invoker set search_path = public, pg_temp as $$
  select public.get_program_finance_transactions(p_program_id,p_search,p_offset,p_limit,null::date);
$$;
revoke all on function public.get_program_finance_transactions(uuid,text,integer,integer) from public, anon;
grant execute on function public.get_program_finance_transactions(uuid,text,integer,integer) to authenticated;
