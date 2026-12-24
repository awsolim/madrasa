import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/lib/supabase/types";

/** Appends to program_finance_audit_events — the trail shown on the finance page. */
export async function recordFinanceAuditEvent(
  supabase: SupabaseClient<Database>,
  event: {
    programId: string;
    studentProfileId?: string | null;
    actorProfileId: string | null;
    eventType: string;
    summary: string;
    metadata?: Record<string, Json>;
  },
) {
  const metadata = { ...event.metadata };
  // Capture names when the action occurs so later section renames or a new
  // application cannot rewrite this event's selected schedule.
  const requestId = metadata.enrollmentRequestId;
  if (typeof requestId === "string" && !metadata.trackNames) {
    const [request, links] = await Promise.all([
      supabase.from("enrollment_requests").select("program_track_id").eq("id", requestId).eq("program_id", event.programId).maybeSingle(),
      supabase.from("enrollment_request_tracks").select("program_track_id").eq("enrollment_request_id", requestId),
    ]);
    if (!request.error && !links.error && request.data) {
      const ids = [...new Set([request.data.program_track_id, ...(links.data ?? []).map(link => link.program_track_id)].filter((id): id is string => Boolean(id)))];
      if (ids.length) {
        const tracks = await supabase.from("program_tracks").select("id,name").eq("program_id", event.programId).in("id", ids);
        if (!tracks.error && tracks.data?.length === ids.length) {
          metadata.trackIds = ids;
          metadata.trackNames = tracks.data.map(track => track.name);
        }
      }
    }
  }
  const { error } = await supabase.from("program_finance_audit_events").insert({
    program_id: event.programId,
    student_profile_id: event.studentProfileId ?? null,
    actor_profile_id: event.actorProfileId,
    event_type: event.eventType,
    summary: event.summary,
    metadata,
  });
  if (error) throw error;
}
