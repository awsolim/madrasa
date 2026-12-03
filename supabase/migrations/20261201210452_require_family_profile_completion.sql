-- New applications need a finished adult profile. Existing applications,
-- enrollments, subscriptions, and paid webhooks remain untouched.
create or replace function public.is_complete_enrollment_profile(check_profile_id uuid)
returns boolean language sql stable security definer set search_path=public,pg_temp as $$
  select exists(select 1 from public.profiles p where p.id=check_profile_id
    and p.account_type in ('student','parent') and nullif(trim(p.full_name),'') is not null
    and p.gender in ('male','female') and p.date_of_birth is not null
    and p.date_of_birth <= (current_date - case when p.account_type='parent' then interval '18 years' else interval '13 years' end)::date
    and case when trim(coalesce(p.phone_number,'')) like '+%' and trim(p.phone_number) not like '+1%'
      then length(regexp_replace(p.phone_number,'[^0-9]','','g')) between 8 and 15
      else regexp_replace(coalesce(p.phone_number,''),'[^0-9]','','g') ~ '^1?[2-9][0-9]{2}[2-9][0-9]{6}$' end);
$$;
revoke all on function public.is_complete_enrollment_profile(uuid) from public,anon,authenticated;
grant execute on function public.is_complete_enrollment_profile(uuid) to service_role;

create or replace function public.require_complete_application_profile()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if tg_op='UPDATE' then
    -- Staff reviews, withdrawals, dismissal flags, and paid completion must work
    -- for the existing roster, including families still supplying old details.
    if new.status <> 'pending' or (old.status='pending' and new.requested_at is not distinct from old.requested_at) then return new; end if;
  end if;
  if not public.is_complete_enrollment_profile(coalesce(new.parent_profile_id,new.student_profile_id)) then
    raise exception 'Finish your profile before applying. Add your account type, name, phone number, gender and date of birth.' using errcode='23514';
  end if;
  if new.parent_profile_id is not null and not exists(select 1 from public.profiles where id=new.parent_profile_id and account_type='parent') then
    raise exception 'A parent account is required to apply for a child.' using errcode='23514';
  end if;
  return new;
end;
$$;
revoke all on function public.require_complete_application_profile() from public,anon,authenticated;
drop trigger if exists require_complete_application_profile on public.enrollment_requests;
create trigger require_complete_application_profile before insert or update on public.enrollment_requests
for each row execute function public.require_complete_application_profile();

-- Reuse the existing completion RPC for both new OAuth users and older accounts.
-- Existing roles/teacher verification cannot be changed by finishing details.
create or replace function public.complete_oauth_profile(
  signup_account_type text,signup_full_name text,signup_phone text,signup_gender text,
  signup_date_of_birth date,signup_mosque_slug text
)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare
  current_profile_id uuid := auth.uid();
  target_mosque_id uuid;
  old_account_type text;
begin
  if current_profile_id is null then raise exception 'Not authenticated' using errcode='42501'; end if;
  select account_type into old_account_type from public.profiles where id=current_profile_id for update;
  if old_account_type is not null and old_account_type is distinct from signup_account_type then
    raise exception 'Your existing account type cannot be changed here.' using errcode='42501';
  end if;
  perform public.validate_signup_profile_details(signup_account_type,signup_gender,signup_date_of_birth);
  if nullif(trim(signup_full_name),'') is null then raise exception 'Full name is required.'; end if;
  if coalesce(signup_phone,'') !~ '^\+[1-9][0-9]{7,14}$'
    or (signup_phone like '+1%' and signup_phone !~ '^\+1[2-9][0-9]{2}[2-9][0-9]{6}$') then
    raise exception 'A valid phone number is required.';
  end if;
  select id into target_mosque_id from public.mosques where slug=signup_mosque_slug limit 1;
  if target_mosque_id is null then raise exception 'Masjid not found'; end if;
  insert into public.profiles(id,full_name,phone_number,account_type,gender,date_of_birth)
  values(current_profile_id,trim(signup_full_name),trim(signup_phone),signup_account_type,
    case when signup_account_type in ('student','parent') then signup_gender else null end,
    case when signup_account_type in ('student','parent') then signup_date_of_birth else null end)
  on conflict(id) do update set full_name=excluded.full_name,phone_number=excluded.phone_number,
    account_type=excluded.account_type,gender=excluded.gender,date_of_birth=excluded.date_of_birth,updated_at=now();
  insert into public.mosque_memberships(mosque_id,profile_id,role,status,teacher_approval_status)
  values(target_mosque_id,current_profile_id,signup_account_type,'active',case when signup_account_type='teacher' then 'pending' else null end)
  on conflict(mosque_id,profile_id) do nothing;
end;
$$;
revoke all on function public.complete_oauth_profile(text,text,text,text,date,text) from public,anon;
grant execute on function public.complete_oauth_profile(text,text,text,text,date,text) to authenticated;
