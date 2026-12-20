begin;

alter function public.guard_reviewed_schedule_change() set search_path = public, pg_temp;

-- These are invoked by database triggers, never by browser RPC calls.
revoke all on function public.guard_pending_schedule_rules() from public, anon, authenticated;
revoke all on function public.guard_schedule_section_space() from public, anon, authenticated;
revoke all on function public.guard_reviewed_schedule_change() from public, anon, authenticated;
grant execute on function public.guard_pending_schedule_rules(), public.guard_schedule_section_space(), public.guard_reviewed_schedule_change() to service_role;

-- The retired approval RPC only directs installed clients to the review flow.
alter function public.approve_track_switch_request(uuid, text) security invoker;
revoke all on function public.approve_track_switch_request(uuid, text) from public, anon;
grant execute on function public.approve_track_switch_request(uuid, text) to authenticated;

commit;
