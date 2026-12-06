-- Parents can register themselves as well as their currently linked children.
-- Read-only snapshots retain invoker rights/RLS. No family, payment, or enrollment rows change.
-- Reading/dismissing an old notification must not hide an unfinished approved registration.
begin;
-- Already present in production; keep fresh installations consistent with the
-- subscription lifecycle field that is cleared when starting a new checkout.
alter table public.program_subscriptions add column if not exists ended_at timestamptz;
create or replace function public.get_applicant_applications_snapshot(p_slug text)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_mosque_id uuid;
  v_account_type text;
  v_is_parent boolean := false;
  v_children jsonb := '[]'::jsonb;
  v_requests jsonb := '[]'::jsonb;
  v_program_ids uuid[];
  v_track_ids uuid[];
  v_student_ids uuid[];
  v_programs jsonb := '[]'::jsonb;
  v_tracks jsonb := '[]'::jsonb;
  v_subscriptions jsonb := '[]'::jsonb;
  v_extra_students jsonb := '[]'::jsonb;
begin
  if v_user_id is null then
    return jsonb_build_object('error', null, 'requests', '[]'::jsonb, 'programs', '[]'::jsonb, 'tracks', '[]'::jsonb, 'subscriptions', '[]'::jsonb, 'children', '[]'::jsonb, 'extraStudents', '[]'::jsonb);
  end if;

  select id into v_mosque_id from public.mosques where slug = p_slug limit 1;
  if v_mosque_id is null then
    return jsonb_build_object('error', 'Masjid not found.', 'requests', '[]'::jsonb, 'programs', '[]'::jsonb, 'tracks', '[]'::jsonb, 'subscriptions', '[]'::jsonb, 'children', '[]'::jsonb, 'extraStudents', '[]'::jsonb);
  end if;

  select account_type into v_account_type from public.profiles where id = v_user_id;
  v_is_parent := lower(coalesce(v_account_type, '')) = 'parent';

  if v_is_parent then
    select coalesce(jsonb_agg(to_jsonb(c)), '[]'::jsonb) into v_children
      from (
        select p.id, p.full_name, p.email, p.phone_number, p.avatar_url, p.age, p.gender, p.date_of_birth, p.account_type
        from public.parent_child_links l join public.profiles p on p.id = l.child_profile_id
        where l.parent_profile_id = v_user_id and l.mosque_id = v_mosque_id
      ) c;

    select coalesce(jsonb_agg(to_jsonb(r) order by r.requested_at desc), '[]'::jsonb) into v_requests
      from public.enrollment_requests r where r.mosque_id = v_mosque_id and (r.student_profile_id = v_user_id or (v_is_parent and r.parent_profile_id = v_user_id and exists (select 1 from public.parent_child_links family where family.parent_profile_id = v_user_id and family.mosque_id = v_mosque_id and family.child_profile_id = r.student_profile_id)));
  else
    select coalesce(jsonb_agg(to_jsonb(r) order by r.requested_at desc), '[]'::jsonb) into v_requests
      from public.enrollment_requests r where r.mosque_id = v_mosque_id and r.student_profile_id = v_user_id;
  end if;

  select array_agg(distinct program_id) into v_program_ids from public.enrollment_requests r where r.mosque_id = v_mosque_id and (r.student_profile_id = v_user_id or (v_is_parent and r.parent_profile_id = v_user_id and exists (select 1 from public.parent_child_links family where family.parent_profile_id = v_user_id and family.mosque_id = v_mosque_id and family.child_profile_id = r.student_profile_id)));
  select array_agg(distinct program_track_id) into v_track_ids from public.enrollment_requests r where r.mosque_id = v_mosque_id and program_track_id is not null and (r.student_profile_id = v_user_id or (v_is_parent and r.parent_profile_id = v_user_id and exists (select 1 from public.parent_child_links family where family.parent_profile_id = v_user_id and family.mosque_id = v_mosque_id and family.child_profile_id = r.student_profile_id)));
  select array_agg(distinct student_profile_id) into v_student_ids from public.enrollment_requests r where r.mosque_id = v_mosque_id and (r.student_profile_id = v_user_id or (v_is_parent and r.parent_profile_id = v_user_id and exists (select 1 from public.parent_child_links family where family.parent_profile_id = v_user_id and family.mosque_id = v_mosque_id and family.child_profile_id = r.student_profile_id)));

  if v_program_ids is not null then
    select coalesce(jsonb_agg(to_jsonb(p)), '[]'::jsonb) into v_programs from public.programs p where p.id = any(v_program_ids);
    if v_student_ids is not null then
      select coalesce(jsonb_agg(to_jsonb(s)), '[]'::jsonb) into v_subscriptions
        from public.program_subscriptions s where s.program_id = any(v_program_ids) and s.student_profile_id = any(v_student_ids);
    end if;
  end if;

  if v_track_ids is not null then
    select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) into v_tracks from public.program_tracks t where t.id = any(v_track_ids);
  end if;

  if v_student_ids is not null then
    select coalesce(jsonb_agg(to_jsonb(p)), '[]'::jsonb) into v_extra_students
      from (select id, full_name, email, phone_number, avatar_url, age, gender, date_of_birth, account_type from public.profiles where id = any(v_student_ids)) p;
  end if;

  return jsonb_build_object(
    'error', null,
    'requests', v_requests,
    'programs', v_programs,
    'tracks', v_tracks,
    'subscriptions', v_subscriptions,
    'children', v_children,
    'extraStudents', v_extra_students
  );
end;
$$;

grant execute on function public.get_applicant_applications_snapshot(text) to authenticated;

create or replace function public.get_student_inbox_snapshot(p_slug text)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_mosque_id uuid;
  v_profile jsonb;
  v_account_type text;
  v_is_parent boolean := false;
  v_child_ids uuid[];
  v_children jsonb := '[]'::jsonb;
  v_target_student_ids uuid[];
  v_enrollments jsonb := '[]'::jsonb;
  v_enrollment_ids uuid[];
  v_enrollment_tracks jsonb := '[]'::jsonb;
  v_requests jsonb := '[]'::jsonb;
  v_withdrawals jsonb := '[]'::jsonb;
  v_notes jsonb := '[]'::jsonb;
  v_known_program_ids uuid[];
  v_request_student_ids uuid[];
  v_note_student_ids uuid[];
  v_request_ids uuid[];
  v_request_parent_ids uuid[];
  v_request_reviewer_ids uuid[];
  v_programs jsonb := '[]'::jsonb;
  v_request_students jsonb := '[]'::jsonb;
  v_note_students jsonb := '[]'::jsonb;
  v_request_parents jsonb := '[]'::jsonb;
  v_request_reviewers jsonb := '[]'::jsonb;
  v_request_track_links jsonb := '[]'::jsonb;
  v_program_tracks jsonb := '[]'::jsonb;
  v_request_subscriptions jsonb := '[]'::jsonb;
  v_note_author_ids uuid[];
  v_note_recipient_ids uuid[];
  v_note_authors jsonb := '[]'::jsonb;
  v_note_recipients jsonb := '[]'::jsonb;
  v_enrolled_program_ids uuid[];
  v_announcements jsonb := '[]'::jsonb;
  v_announcement_ids uuid[];
  v_announcement_author_ids uuid[];
  v_announcement_authors jsonb := '[]'::jsonb;
  v_announcement_receipts jsonb := '[]'::jsonb;
  v_empty jsonb;
begin
  v_empty := jsonb_build_object(
    'error', null, 'profile', null, 'accountType', null, 'requests', '[]'::jsonb,
    'withdrawals', '[]'::jsonb, 'notes', '[]'::jsonb, 'programs', '[]'::jsonb,
    'requestStudents', '[]'::jsonb, 'noteStudents', '[]'::jsonb, 'requestParents', '[]'::jsonb,
    'requestReviewers', '[]'::jsonb, 'requestTrackLinks', '[]'::jsonb, 'programTracks', '[]'::jsonb,
    'requestSubscriptions', '[]'::jsonb, 'noteAuthors', '[]'::jsonb, 'noteRecipients', '[]'::jsonb,
    'announcements', '[]'::jsonb, 'announcementAuthors', '[]'::jsonb, 'announcementReceipts', '[]'::jsonb,
    'children', '[]'::jsonb, 'enrolledTrackIdsByProgramId', '{}'::jsonb, 'enrolledJoinDatesByProgramId', '{}'::jsonb
  );

  if v_user_id is null then
    return v_empty;
  end if;

  select id into v_mosque_id from public.mosques where slug = p_slug limit 1;
  if v_mosque_id is null then
    return v_empty;
  end if;

  select to_jsonb(p) into v_profile
    from (select id, full_name, email, phone_number, avatar_url, age, gender, date_of_birth, account_type from public.profiles where id = v_user_id) p;
  select account_type into v_account_type from public.profiles where id = v_user_id;
  v_is_parent := lower(coalesce(v_account_type, '')) = 'parent';

  if v_is_parent then
    select array_agg(child_profile_id) into v_child_ids
      from public.parent_child_links where parent_profile_id = v_user_id and mosque_id = v_mosque_id;
    if v_child_ids is not null then
      select coalesce(jsonb_agg(to_jsonb(c)), '[]'::jsonb) into v_children
        from (select id, full_name, email, phone_number, avatar_url, age, gender, date_of_birth, account_type from public.profiles where id = any(v_child_ids)) c;
    end if;
    v_target_student_ids := array[v_user_id] || coalesce(v_child_ids, array[]::uuid[]);
  else
    v_target_student_ids := array[v_user_id];
  end if;

  select coalesce(jsonb_agg(to_jsonb(e)), '[]'::jsonb) into v_enrollments
    from (select id, program_id, student_profile_id, program_track_id, created_at, status from public.enrollments where student_profile_id = any(v_target_student_ids)) e;

  if v_is_parent then
    select coalesce(jsonb_agg(to_jsonb(r) order by r.requested_at desc), '[]'::jsonb) into v_requests
      from public.enrollment_requests r where r.mosque_id = v_mosque_id and (r.student_profile_id = v_user_id or (v_is_parent and r.parent_profile_id = v_user_id and exists (select 1 from public.parent_child_links family where family.parent_profile_id = v_user_id and family.mosque_id = v_mosque_id and family.child_profile_id = r.student_profile_id))) and (r.student_dismissed_at is null or (r.status = 'approved' and r.admission_completed_at is null));
    select coalesce(jsonb_agg(to_jsonb(w) order by w.requested_at desc), '[]'::jsonb) into v_withdrawals
      from public.withdrawal_requests w where w.mosque_id = v_mosque_id and (w.student_profile_id = v_user_id or (w.student_profile_id = any(v_target_student_ids) and (w.parent_profile_id = v_user_id or w.requested_by = v_user_id))) and w.student_dismissed_at is null;
  else
    select coalesce(jsonb_agg(to_jsonb(r) order by r.requested_at desc), '[]'::jsonb) into v_requests
      from public.enrollment_requests r where r.mosque_id = v_mosque_id and r.student_profile_id = v_user_id and (r.student_dismissed_at is null or (r.status = 'approved' and r.admission_completed_at is null));
    select coalesce(jsonb_agg(to_jsonb(w) order by w.requested_at desc), '[]'::jsonb) into v_withdrawals
      from public.withdrawal_requests w where w.mosque_id = v_mosque_id and w.student_profile_id = v_user_id and w.student_dismissed_at is null;
  end if;

  select array_agg(id) into v_enrollment_ids from public.enrollments where student_profile_id = any(v_target_student_ids);
  if v_enrollment_ids is not null then
    select coalesce(jsonb_agg(to_jsonb(et)), '[]'::jsonb) into v_enrollment_tracks
      from (select enrollment_id, program_track_id from public.enrollment_tracks where enrollment_id = any(v_enrollment_ids)) et;
  end if;

  -- Notes: one query for every (program, student) pair the target students are ACTIVELY
  -- enrolled in -- matches the exact set the old per-thread loop fetched, just in one call.
  select coalesce(jsonb_agg(to_jsonb(n)), '[]'::jsonb) into v_notes
    from public.program_student_notes n
    where exists (
      select 1 from public.enrollments e
      where e.program_id = n.program_id and e.student_profile_id = n.student_profile_id
        and e.student_profile_id = any(v_target_student_ids)
        and lower(coalesce(e.status, 'active')) not in ('kicked', 'withdrawn', 'inactive', 'cancelled', 'canceled')
    );

  select array_agg(distinct id) into v_known_program_ids
    from (
      select program_id as id from public.enrollments where student_profile_id = any(v_target_student_ids)
        and lower(coalesce(status, 'active')) not in ('kicked', 'withdrawn', 'inactive', 'cancelled', 'canceled')
      union
      select program_id from public.enrollment_requests r where r.mosque_id = v_mosque_id and (r.student_dismissed_at is null or (r.status = 'approved' and r.admission_completed_at is null))
        and (r.student_profile_id = v_user_id or (v_is_parent and r.parent_profile_id = v_user_id and exists (select 1 from public.parent_child_links family where family.parent_profile_id = v_user_id and family.mosque_id = v_mosque_id and family.child_profile_id = r.student_profile_id)))
      union
      select program_id from public.withdrawal_requests where mosque_id = v_mosque_id and student_dismissed_at is null
        and (student_profile_id = v_user_id or (v_is_parent and student_profile_id = any(v_target_student_ids) and (parent_profile_id = v_user_id or requested_by = v_user_id)))
      union
      select program_id from public.program_student_notes n
      where exists (
        select 1 from public.enrollments e
        where e.program_id = n.program_id and e.student_profile_id = n.student_profile_id
          and e.student_profile_id = any(v_target_student_ids)
          and lower(coalesce(e.status, 'active')) not in ('kicked', 'withdrawn', 'inactive', 'cancelled', 'canceled')
      )
    ) x;

  if v_known_program_ids is not null then
    select coalesce(jsonb_agg(to_jsonb(p)), '[]'::jsonb) into v_programs from public.programs p where p.id = any(v_known_program_ids);
    select coalesce(jsonb_agg(to_jsonb(t) order by t.sort_order), '[]'::jsonb) into v_program_tracks
      from public.program_tracks t where t.program_id = any(v_known_program_ids) and t.is_active = true;
  end if;

  select array_agg(distinct student_profile_id) into v_request_student_ids
    from (
      select student_profile_id from public.enrollment_requests r where r.mosque_id = v_mosque_id and (r.student_dismissed_at is null or (r.status = 'approved' and r.admission_completed_at is null))
        and (r.student_profile_id = v_user_id or (v_is_parent and r.parent_profile_id = v_user_id and exists (select 1 from public.parent_child_links family where family.parent_profile_id = v_user_id and family.mosque_id = v_mosque_id and family.child_profile_id = r.student_profile_id)))
      union
      select student_profile_id from public.withdrawal_requests where mosque_id = v_mosque_id and student_dismissed_at is null
        and (student_profile_id = v_user_id or (v_is_parent and student_profile_id = any(v_target_student_ids) and (parent_profile_id = v_user_id or requested_by = v_user_id)))
    ) x;

  select array_agg(distinct student_profile_id) into v_note_student_ids
    from public.program_student_notes n
    where exists (
      select 1 from public.enrollments e
      where e.program_id = n.program_id and e.student_profile_id = n.student_profile_id
        and e.student_profile_id = any(v_target_student_ids)
        and lower(coalesce(e.status, 'active')) not in ('kicked', 'withdrawn', 'inactive', 'cancelled', 'canceled')
    );

  select array_agg(id) into v_request_ids from public.enrollment_requests r where r.mosque_id = v_mosque_id and (r.student_dismissed_at is null or (r.status = 'approved' and r.admission_completed_at is null))
    and (r.student_profile_id = v_user_id or (v_is_parent and r.parent_profile_id = v_user_id and exists (select 1 from public.parent_child_links family where family.parent_profile_id = v_user_id and family.mosque_id = v_mosque_id and family.child_profile_id = r.student_profile_id)));
  select array_agg(distinct parent_profile_id) into v_request_parent_ids from public.enrollment_requests r where r.mosque_id = v_mosque_id and (r.student_dismissed_at is null or (r.status = 'approved' and r.admission_completed_at is null)) and parent_profile_id is not null
    and (r.student_profile_id = v_user_id or (v_is_parent and r.parent_profile_id = v_user_id and exists (select 1 from public.parent_child_links family where family.parent_profile_id = v_user_id and family.mosque_id = v_mosque_id and family.child_profile_id = r.student_profile_id)));
  select array_agg(distinct reviewed_by) into v_request_reviewer_ids from public.enrollment_requests r where r.mosque_id = v_mosque_id and (r.student_dismissed_at is null or (r.status = 'approved' and r.admission_completed_at is null)) and reviewed_by is not null
    and (r.student_profile_id = v_user_id or (v_is_parent and r.parent_profile_id = v_user_id and exists (select 1 from public.parent_child_links family where family.parent_profile_id = v_user_id and family.mosque_id = v_mosque_id and family.child_profile_id = r.student_profile_id)));

  if v_request_student_ids is not null then
    select coalesce(jsonb_agg(to_jsonb(p)), '[]'::jsonb) into v_request_students
      from (select id, full_name, email, phone_number, avatar_url, age, gender, date_of_birth, account_type from public.profiles where id = any(v_request_student_ids)) p;
    if v_known_program_ids is not null then
      select coalesce(jsonb_agg(to_jsonb(s)), '[]'::jsonb) into v_request_subscriptions
        from public.program_subscriptions s where s.program_id = any(v_known_program_ids) and s.student_profile_id = any(v_request_student_ids);
    end if;
  end if;

  if v_note_student_ids is not null then
    select coalesce(jsonb_agg(to_jsonb(p)), '[]'::jsonb) into v_note_students
      from (select id, full_name, email, phone_number, avatar_url, age, gender, date_of_birth, account_type from public.profiles where id = any(v_note_student_ids)) p;
  end if;

  if v_request_parent_ids is not null then
    select coalesce(jsonb_agg(to_jsonb(p)), '[]'::jsonb) into v_request_parents
      from (select id, full_name, email, phone_number, avatar_url from public.profiles where id = any(v_request_parent_ids)) p;
  end if;

  if v_request_reviewer_ids is not null then
    select coalesce(jsonb_agg(to_jsonb(p)), '[]'::jsonb) into v_request_reviewers from public.profiles p where p.id = any(v_request_reviewer_ids);
  end if;

  if v_request_ids is not null then
    select coalesce(jsonb_agg(to_jsonb(l)), '[]'::jsonb) into v_request_track_links
      from public.enrollment_request_tracks l where l.enrollment_request_id = any(v_request_ids);
  end if;

  select array_agg(distinct author_profile_id) into v_note_author_ids from public.program_student_notes n where author_profile_id is not null and exists (
    select 1 from public.enrollments e where e.program_id = n.program_id and e.student_profile_id = n.student_profile_id
      and e.student_profile_id = any(v_target_student_ids)
      and lower(coalesce(e.status, 'active')) not in ('kicked', 'withdrawn', 'inactive', 'cancelled', 'canceled')
  );
  select array_agg(distinct recipient_profile_id) into v_note_recipient_ids from public.program_student_notes n where recipient_profile_id is not null and exists (
    select 1 from public.enrollments e where e.program_id = n.program_id and e.student_profile_id = n.student_profile_id
      and e.student_profile_id = any(v_target_student_ids)
      and lower(coalesce(e.status, 'active')) not in ('kicked', 'withdrawn', 'inactive', 'cancelled', 'canceled')
  );
  if v_note_author_ids is not null then
    select coalesce(jsonb_agg(to_jsonb(p)), '[]'::jsonb) into v_note_authors from public.profiles p where p.id = any(v_note_author_ids);
  end if;
  if v_note_recipient_ids is not null then
    select coalesce(jsonb_agg(to_jsonb(p)), '[]'::jsonb) into v_note_recipients from public.profiles p where p.id = any(v_note_recipient_ids);
  end if;

  -- Announcements: one query for every actively-enrolled program instead of one round-trip
  -- per program; TypeScript keeps only the newest 25 per program, same as the old per-thread LIMIT.
  select array_agg(distinct program_id) into v_enrolled_program_ids
    from public.enrollments where student_profile_id = any(v_target_student_ids)
      and lower(coalesce(status, 'active')) not in ('kicked', 'withdrawn', 'inactive', 'cancelled', 'canceled');

  if v_enrolled_program_ids is not null then
    select coalesce(jsonb_agg(to_jsonb(a) order by a.created_at desc), '[]'::jsonb) into v_announcements
      from public.program_announcements a where a.program_id = any(v_enrolled_program_ids);

    select array_agg(id) into v_announcement_ids from public.program_announcements where program_id = any(v_enrolled_program_ids);
    select array_agg(distinct author_profile_id) into v_announcement_author_ids from public.program_announcements where program_id = any(v_enrolled_program_ids) and author_profile_id is not null;

    if v_announcement_author_ids is not null then
      select coalesce(jsonb_agg(to_jsonb(p)), '[]'::jsonb) into v_announcement_authors from public.profiles p where p.id = any(v_announcement_author_ids);
    end if;
    if v_announcement_ids is not null then
      select coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb) into v_announcement_receipts
        from public.program_announcement_receipts r where r.profile_id = v_user_id and r.announcement_id = any(v_announcement_ids);
    end if;
  end if;

  return jsonb_build_object(
    'error', null,
    'profile', v_profile,
    'accountType', v_account_type,
    'children', v_children,
    'enrollments', v_enrollments,
    'enrollmentTracks', v_enrollment_tracks,
    'requests', v_requests,
    'withdrawals', v_withdrawals,
    'notes', v_notes,
    'programs', v_programs,
    'requestStudents', v_request_students,
    'noteStudents', v_note_students,
    'requestParents', v_request_parents,
    'requestReviewers', v_request_reviewers,
    'requestTrackLinks', v_request_track_links,
    'programTracks', v_program_tracks,
    'requestSubscriptions', v_request_subscriptions,
    'noteAuthors', v_note_authors,
    'noteRecipients', v_note_recipients,
    'announcements', v_announcements,
    'announcementAuthors', v_announcement_authors,
    'announcementReceipts', v_announcement_receipts
  );
end;
$$;

grant execute on function public.get_student_inbox_snapshot(text) to authenticated;

create or replace function public.get_notification_counts(p_slug text, p_audience text)
returns jsonb language plpgsql stable security invoker
set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_mosque uuid;
  v_parent boolean;
  v_result jsonb;
begin
  if v_user is null then raise exception 'Sign in required.' using errcode = '42501'; end if;
  if p_audience not in ('student', 'teacher') or p_audience is null then
    raise exception 'Invalid notification audience.';
  end if;
  select id into v_mosque from public.mosques where slug = p_slug;
  select account_type = 'parent' into v_parent from public.profiles where id = v_user;

  if p_audience = 'student' then
    with targets as materialized (
      select child_profile_id as id from public.parent_child_links
        where mosque_id = v_mosque and parent_profile_id = v_user and coalesce(v_parent, false)
      union select v_user
    ), state as materialized (
      select notification_key from public.teacher_notification_state where user_id = v_user and seen_at is not null
    ), requests as materialized (
      select r.status, r.reviewed_at, (r.status = 'approved' and r.admission_completed_at is null) as needs_action,
        r.id::text || ':' || r.status || ':' || coalesce(to_jsonb(coalesce(r.reviewed_at, r.requested_at)) #>> '{}', '') as notification_key
      from public.enrollment_requests r
      where r.mosque_id = v_mosque and (r.student_dismissed_at is null or (r.status = 'approved' and r.admission_completed_at is null))
        and (r.student_profile_id = v_user or (coalesce(v_parent, false) and r.parent_profile_id = v_user and exists (select 1 from public.parent_child_links family where family.parent_profile_id = v_user and family.mosque_id = v_mosque and family.child_profile_id = r.student_profile_id)))
    ), enrollments as materialized (
      select e.* from public.enrollments e join public.programs p on p.id = e.program_id
      where e.student_profile_id in (select id from targets) and p.mosque_id = v_mosque
        and lower(coalesce(e.status, 'active')) not in ('kicked', 'withdrawn', 'inactive', 'cancelled', 'canceled')
    ), visible_announcements as (
      select a.id from public.program_announcements a
      where a.deleted_at is null and exists (
        select 1 from enrollments e where e.program_id = a.program_id
      ) and a.created_at >= (select min(e.created_at) from enrollments e where e.program_id = a.program_id)
      and (
        coalesce(cardinality(a.target_program_track_ids), 0) = 0
        or not exists (
          select 1 from enrollments e where e.program_id = a.program_id and (e.program_track_id is not null
            or exists (select 1 from public.enrollment_tracks t where t.enrollment_id = e.id))
        )
        or exists (
          select 1 from enrollments e where e.program_id = a.program_id and (
            e.program_track_id = any(a.target_program_track_ids)
            or exists (select 1 from public.enrollment_tracks t where t.enrollment_id = e.id and t.program_track_id = any(a.target_program_track_ids))
          )
        )
      )
    )
    select jsonb_build_object(
      'announcementCount', (select count(*) from visible_announcements a where not exists (
        select 1 from public.program_announcement_receipts r where r.announcement_id = a.id and r.profile_id = v_user
          and (r.read_at is not null or r.dismissed_at is not null)
      )),
      'noteCount', (select count(*) from public.program_student_notes n where n.mosque_id = v_mosque
        and n.student_profile_id in (select id from targets) and n.seen_at is null),
      'requestCount', (select count(*) from requests r where (r.status <> 'pending' or r.reviewed_at is not null)
        and (r.needs_action or not exists (select 1 from state s where s.notification_key = r.notification_key)))
        + (select count(*) from public.withdrawal_requests w where w.mosque_id = v_mosque and w.student_dismissed_at is null
          and (w.student_profile_id = v_user or (coalesce(v_parent, false) and w.student_profile_id in (select id from targets) and (w.parent_profile_id = v_user or w.requested_by = v_user)))
          and not exists (select 1 from state s where s.notification_key = 'withdrawal:' || w.id::text || ':' || w.status || ':' || coalesce(to_jsonb(coalesce(w.reviewed_at, w.requested_at)) #>> '{}', ''))),
      'actionRequired', exists(select 1 from requests where needs_action)
    ) into v_result;
  else
    with programs as materialized (
      select p.id,
        coalesce(p.director_profile_id, p.teacher_profile_id) = v_user or exists (
          select 1 from public.program_teachers t where t.program_id = p.id and t.teacher_profile_id = v_user and t.role = 'director'
        ) as director
      from public.programs p where p.mosque_id = v_mosque and p.is_active = true and (
        coalesce(p.director_profile_id, p.teacher_profile_id) = v_user or exists (
          select 1 from public.program_teachers t where t.program_id = p.id and t.teacher_profile_id = v_user
            and (t.role = 'director' or t.can_view_applications or t.can_decide_applications)
        )
      )
    ), state as materialized (
      select notification_key, seen_at, dismissed_at from public.teacher_notification_state where user_id = v_user
    ), requests as materialized (
      select r.status, r.admission_completed_at, case when r.admission_completed_at is not null
        then 'admission-complete:' || r.id::text || ':' || (to_jsonb(r.admission_completed_at) #>> '{}')
        else 'application:' || r.id::text || ':' || coalesce(to_jsonb(r.requested_at) #>> '{}', '') end as notification_key
      from public.enrollment_requests r where r.program_id in (select id from programs) and r.teacher_dismissed_at is null
    ), withdrawals as materialized (
      select 'withdrawal:' || w.id::text || ':' || w.status || ':' || coalesce(to_jsonb(coalesce(w.reviewed_at, w.requested_at)) #>> '{}', '') as notification_key
      from public.withdrawal_requests w where w.program_id in (select id from programs where director)
        and w.status = 'pending' and w.teacher_dismissed_at is null
    ), instructor_events as materialized (
      select e.* from public.program_instructor_events e where e.program_id in (select id from programs where director)
    ), instructors as (
      select 'instructor:' || case when event_type = 'resigned' then 'resigned' else 'joined' end || ':' || id::text || ':' || coalesce(teacher_profile_id::text, '') as notification_key
      from instructor_events
      union all
      select 'instructor:joined:' || t.id::text || ':' || t.teacher_profile_id::text
      from public.program_teachers t where t.program_id in (select id from programs where director)
        and t.role = 'instructor' and t.teacher_profile_id is not null
        and not exists (select 1 from instructor_events e where e.event_type = 'joined' and e.assignment_id = t.id)
    ), switches as materialized (
      select t.status, 'track-switch:' || t.id::text || ':' || t.status || ':' || coalesce(to_jsonb(t.requested_at) #>> '{}', '') as notification_key
      from public.program_track_switch_requests t where t.program_id in (select id from programs where director)
    )
    select jsonb_build_object(
      'announcementCount', 0, 'noteCount', 0,
      'requestCount', (select count(*) from requests r where (r.admission_completed_at is not null or r.status = 'pending')
        and not exists (select 1 from state s where s.notification_key = r.notification_key and s.seen_at is not null))
        + (select count(*) from withdrawals w where not exists (select 1 from state s where s.notification_key = w.notification_key and s.seen_at is not null))
        + (select count(*) from instructors i where not exists (select 1 from state s where s.notification_key = i.notification_key and (s.seen_at is not null or s.dismissed_at is not null)))
        + (select count(*) from switches t where not exists (select 1 from state s where s.notification_key = t.notification_key and s.seen_at is not null)),
      'actionRequired', exists(select 1 from requests where status = 'pending') or exists(select 1 from withdrawals) or exists(select 1 from switches where status = 'pending')
    ) into v_result;
  end if;
  return v_result;
end;
$$;
revoke all on function public.get_notification_counts(text, text) from public, anon;
grant execute on function public.get_notification_counts(text, text) to authenticated;

revoke all on function public.get_applicant_applications_snapshot(text) from public, anon;
revoke all on function public.get_student_inbox_snapshot(text) from public, anon;
grant execute on function public.get_applicant_applications_snapshot(text), public.get_student_inbox_snapshot(text) to authenticated;
commit;
