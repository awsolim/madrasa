-- A single transaction validates scope, grants class access and records the event.
-- Does not change the member's account type, masjid permissions or class director.
create or replace function public.admin_assign_class_instructor(
  p_program_id uuid, p_teacher_id uuid, p_actor_id uuid, p_permissions jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_program public.programs%rowtype;
  v_assignment_id uuid;
  v_event_id uuid;
  v_key text;
begin
  select * into v_program from public.programs where id = p_program_id for update;
  if not found then raise exception 'Class not found' using errcode = 'P0002'; end if;
  if not public.has_mosque_role(v_program.mosque_id, array['admin'], p_actor_id) then
    raise exception 'Only a masjid admin can assign instructors' using errcode = '42501';
  end if;
  if v_program.publication_status = 'archived' or v_program.lifecycle_status in ('completed', 'cancelled', 'archived') then
    raise exception 'This class is closed' using errcode = '22023';
  end if;
  -- Lock the target membership/profile so concurrent suspension cannot bypass eligibility.
  perform 1 from public.mosque_memberships mm join public.profiles pr on pr.id = mm.profile_id
    where mm.mosque_id = v_program.mosque_id and mm.profile_id = p_teacher_id
      and mm.role = 'teacher' and mm.status = 'active' and pr.account_type = 'teacher'
    for share of mm, pr;
  if not found then
    raise exception 'An active teacher account in this masjid is required' using errcode = '22023';
  end if;
  if p_permissions is null or jsonb_typeof(p_permissions) <> 'object' then
    raise exception 'Invalid instructor permissions' using errcode = '22023';
  end if;
  if (select count(*) from jsonb_object_keys(p_permissions)) <> 8 then
    raise exception 'Invalid instructor permissions' using errcode = '22023';
  end if;
  foreach v_key in array array['can_view_student_records','can_manage_enrollments','can_view_applications',
    'can_decide_applications','can_edit_class','can_manage_finances','can_announce','can_send_direct_invitations'] loop
    if jsonb_typeof(p_permissions->v_key) is distinct from 'boolean' then
      raise exception 'Invalid instructor permissions' using errcode = '22023';
    end if;
  end loop;
  if (p_permissions->>'can_decide_applications')::boolean and not (p_permissions->>'can_view_applications')::boolean then
    raise exception 'Accepting applications requires viewing applications' using errcode = '22023';
  end if;
  if v_program.director_profile_id = p_teacher_id or v_program.teacher_profile_id = p_teacher_id
    or exists (select 1 from public.program_teachers where program_id = p_program_id and teacher_profile_id = p_teacher_id) then
    raise exception 'Already assigned to this class. Manage their existing permissions from Instructors.' using errcode = '23505';
  end if;
  insert into public.program_teachers(program_id, teacher_profile_id, role,
    can_view_student_records, can_manage_enrollments, can_view_applications, can_decide_applications,
    can_edit_class, can_manage_finances, can_announce, can_send_direct_invitations)
  values (p_program_id, p_teacher_id, 'instructor',
    (p_permissions->>'can_view_student_records')::boolean, (p_permissions->>'can_manage_enrollments')::boolean,
    (p_permissions->>'can_view_applications')::boolean, (p_permissions->>'can_decide_applications')::boolean,
    (p_permissions->>'can_edit_class')::boolean, (p_permissions->>'can_manage_finances')::boolean,
    (p_permissions->>'can_announce')::boolean, (p_permissions->>'can_send_direct_invitations')::boolean)
  returning id into v_assignment_id;
  insert into public.program_instructor_events(program_id, assignment_id, teacher_profile_id, event_type, actor_profile_id, actor_display_name)
  values (p_program_id, v_assignment_id, p_teacher_id, 'joined', p_actor_id,
    (select coalesce(full_name, email) from public.profiles where id = p_actor_id))
  returning id into v_event_id;
  return jsonb_build_object('assignmentId',v_assignment_id,'eventId',v_event_id,'title',v_program.title,'mosqueId',v_program.mosque_id);
end;
$$;

revoke all on function public.admin_assign_class_instructor(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.admin_assign_class_instructor(uuid, uuid, uuid, jsonb) to service_role;
