-- Retain the legacy departure event type for older inbox/count RPCs, with an
-- explicit distinction for newly recorded removals versus self-resignations.
-- Historical departures stay unknown; no old event is reclassified by guess.
alter table public.program_instructor_events
  add column if not exists departure_kind text check (departure_kind in ('removed','resigned')),
  add column if not exists actor_profile_id uuid references public.profiles(id) on delete set null,
  add column if not exists actor_display_name text;

create or replace function public.remove_program_instructor(
  p_program_id uuid,p_assignment_id uuid,p_actor_profile_id uuid,p_expected_teacher_id uuid
)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare v_assignment public.program_teachers; v_actor text;
begin
  if not coalesce(public.can_manage_program(p_program_id,p_actor_profile_id),false) then
    raise exception 'Class management access required.' using errcode='42501';
  end if;
  select * into v_assignment from public.program_teachers
    where id=p_assignment_id and program_id=p_program_id and role='instructor' for update;
  if not found then return false; end if;
  if v_assignment.teacher_profile_id is distinct from p_expected_teacher_id then
    raise exception 'This invitation or instructor changed. Refresh and review before removing.' using errcode='40001';
  end if;
  if v_assignment.teacher_profile_id is not null then
    select coalesce(nullif(trim(full_name),''),'Director or administrator') into v_actor from public.profiles where id=p_actor_profile_id;
    insert into public.program_instructor_events(program_id,assignment_id,teacher_profile_id,event_type,departure_kind,actor_profile_id,actor_display_name)
    values(p_program_id,v_assignment.id,v_assignment.teacher_profile_id,'resigned','removed',p_actor_profile_id,v_actor);
  end if;
  delete from public.program_teachers where id=v_assignment.id;
  return true;
end;
$$;
revoke all on function public.remove_program_instructor(uuid,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.remove_program_instructor(uuid,uuid,uuid,uuid) to service_role;

create or replace function public.resign_program_instructor(target_program_id uuid)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare v_actor uuid:=auth.uid(); v_assignment uuid; v_name text;
begin
  if v_actor is null then raise exception 'Not authenticated' using errcode='42501'; end if;
  select id into v_assignment from public.program_teachers
    where program_id=target_program_id and teacher_profile_id=v_actor and role='instructor' for update;
  if v_assignment is null then raise exception 'Instructor assignment not found'; end if;
  select full_name into v_name from public.profiles where id=v_actor;
  insert into public.program_instructor_events(program_id,assignment_id,teacher_profile_id,event_type,departure_kind,actor_profile_id,actor_display_name)
  values(target_program_id,v_assignment,v_actor,'resigned','resigned',v_actor,v_name);
  delete from public.program_teachers where id=v_assignment;
end;
$$;
revoke all on function public.resign_program_instructor(uuid) from public,anon;
grant execute on function public.resign_program_instructor(uuid) to authenticated;
