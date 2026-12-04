-- RLS determines which applications a caller may access. These invoker triggers
-- also restrict which fields and transitions a family may change directly.
-- Trusted server/service operations and existing authorized SECURITY DEFINER
-- registration/invitation RPCs retain their current behavior.
create or replace function public.guard_family_application_write()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  clean_application boolean;
begin
  if current_user not in ('anon', 'authenticated') then
    return new;
  end if;

  if not exists (select 1 from public.programs p where p.id = new.program_id and p.mosque_id = new.mosque_id) then
    raise exception 'Application and class must belong to the same masjid.' using errcode = '23514';
  end if;
  if tg_op = 'UPDATE' and
    (new.id, new.mosque_id, new.program_id, new.student_profile_id, new.parent_profile_id, new.admission_source, new.source_student_invite_id)
    is distinct from
    (old.id, old.mosque_id, old.program_id, old.student_profile_id, old.parent_profile_id, old.admission_source, old.source_student_invite_id) then
    raise exception 'An existing application cannot be transferred to another person or class.' using errcode = '42501';
  end if;

  if public.can_decide_program_applications(new.program_id) then
    return new;
  end if;
  if auth.uid() is null or not (
    (new.student_profile_id = auth.uid() and new.parent_profile_id is null)
    or (new.parent_profile_id = auth.uid() and public.is_parent_of_child(new.student_profile_id, auth.uid(), new.mosque_id))
  ) then
    raise exception 'This application is not linked to your account.' using errcode = '42501';
  end if;

  if tg_op = 'UPDATE' then
    -- Dismissal only affects the caller's inbox, including completed records.
    if (to_jsonb(new) - 'student_dismissed_at') = (to_jsonb(old) - 'student_dismissed_at') then
      return new;
    end if;
    if old.status in ('pending', 'waitlisted', 'approved') and old.admission_completed_at is null
      and new.status = 'cancelled'
      and (to_jsonb(new) - array['status', 'student_dismissed_at']) = (to_jsonb(old) - array['status', 'student_dismissed_at']) then
      return new;
    end if;
    if old.status not in ('pending', 'cancelled', 'rejected') or new.status <> 'pending' then
      raise exception 'This application has already been reviewed. Use registration or contact the director.' using errcode = '42501';
    end if;
  end if;

  clean_application := new.status = 'pending'
    and new.reviewed_by is null and new.reviewed_at is null
    and new.review_note is null and new.decision_note is null
    and new.approved_price_monthly_cents is null and new.approved_price_annual_cents is null
    and not coalesce(new.payment_bypassed, false) and not coalesce(new.payment_bypass_external, false)
    and new.payment_terms_id is null and new.admission_completed_at is null
    and new.teacher_dismissed_at is null and new.student_dismissed_at is null;
  if not coalesce(clean_application, false) then
    raise exception 'Only the director can approve an application or set its payment terms.' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' and (new.admission_source <> 'application' or new.source_student_invite_id is not null) then
    raise exception 'Invitation registration must use the invitation workflow.' using errcode = '42501';
  end if;
  if exists (select 1 from public.enrollments e where e.program_id = new.program_id and e.student_profile_id = new.student_profile_id and e.status = 'active') then
    raise exception 'This student is already enrolled in this class.' using errcode = '23514';
  end if;
  return new;
end;
$$;

create or replace trigger guard_family_application_write
before insert or update on public.enrollment_requests
for each row execute function public.guard_family_application_write();

create or replace function public.guard_family_application_tracks()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  request_id uuid;
  request_ids uuid[];
  application public.enrollment_requests%rowtype;
begin
  if current_user in ('anon', 'authenticated') then
    request_ids := case when tg_op = 'INSERT' then array[new.enrollment_request_id]
      when tg_op = 'DELETE' then array[old.enrollment_request_id]
      else array[old.enrollment_request_id, new.enrollment_request_id] end;
    foreach request_id in array request_ids loop
      -- Serialize track edits with a concurrent approval of this application.
      select * into application from public.enrollment_requests where id = request_id for update;
      if not found then
        raise exception 'Application not found.' using errcode = '42501';
      end if;
      if not public.can_manage_program(application.program_id) and (
        application.status <> 'pending' or not (
          (application.student_profile_id = auth.uid() and application.parent_profile_id is null)
          or (application.parent_profile_id = auth.uid() and public.is_parent_of_child(application.student_profile_id, auth.uid(), application.mosque_id))
        )
      ) then
        raise exception 'Class sections cannot be changed after application review.' using errcode = '42501';
      end if;
    end loop;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

create or replace trigger guard_family_application_tracks
before insert or update or delete on public.enrollment_request_tracks
for each row execute function public.guard_family_application_tracks();
