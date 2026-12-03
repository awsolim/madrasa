-- Unread badges describe new information, independently of unresolved work.
create or replace function public.get_admin_notification_counts(p_slug text)
returns jsonb language sql stable security invoker set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'unreadCount',count(*) filter(where state.seen_at is null),
    'attentionCount',count(*) filter(where items.needs_action),
    'attentionUnreadCount',count(*) filter(where items.needs_action and state.seen_at is null),
    'recentUnreadCount',count(*) filter(where not items.needs_action and state.seen_at is null))
  from public.admin_notification_items(p_slug) items
  left join public.teacher_notification_state state
    on state.user_id = auth.uid() and state.notification_key = items.notification_key;
$$;
revoke all on function public.get_admin_notification_counts(text) from public, anon;
grant execute on function public.get_admin_notification_counts(text) to authenticated;

-- Mark the current authorized snapshot read without loading every history page.
-- This never resolves, dismisses or modifies the underlying operational records.
create or replace function public.mark_admin_notifications_read(p_slug text)
returns integer language plpgsql security invoker set search_path = public, pg_temp as $$
declare v_count integer;
begin
  insert into public.teacher_notification_state(user_id,notification_key,seen_at)
  select auth.uid(),items.notification_key,statement_timestamp()
  from public.admin_notification_items(p_slug) items
  left join public.teacher_notification_state state
    on state.user_id = auth.uid() and state.notification_key = items.notification_key
  where state.seen_at is null
  on conflict(user_id,notification_key) do update set seen_at = excluded.seen_at
    where teacher_notification_state.seen_at is null;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function public.mark_admin_notifications_read(text) from public, anon;
grant execute on function public.mark_admin_notifications_read(text) to authenticated;
