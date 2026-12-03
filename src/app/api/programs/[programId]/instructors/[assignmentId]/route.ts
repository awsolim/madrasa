import { requireProgramManageAccess } from "@/lib/programs/auth";
import { createSupabaseServiceClient } from "@/lib/supabase/service";
import { logServerError } from "@/lib/monitoring/log-error";

export const runtime = "nodejs";

export async function DELETE(request: Request, { params }: { params: Promise<{ programId: string; assignmentId: string }> }) {
  try {
    const { programId, assignmentId } = await params;
    const authorization = request.headers.get("authorization") ?? "";
    const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
    if (!token) return Response.json({ error: "Not authenticated." }, { status: 401 });
    const body=await request.json().catch(()=>null) as {confirmed?:unknown;expectedTeacherId?:unknown}|null;
    if(body?.confirmed!==true || !(body.expectedTeacherId===null || (typeof body.expectedTeacherId==="string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.expectedTeacherId)))) {
      return Response.json({error:"Confirm the instructor or invitation before removing it."},{status:400});
    }
    const supabase = createSupabaseServiceClient();
    const { data: { user } } = await supabase.auth.getUser(token);
    if (!user) return Response.json({ error: "Not authenticated." }, { status: 401 });
    const access = await requireProgramManageAccess(supabase, programId, user.id);
    if (!access.ok) return Response.json({ error: access.error }, { status: access.status });
    const {data:removed,error}=await supabase.rpc("remove_program_instructor",{p_program_id:programId,p_assignment_id:assignmentId,p_actor_profile_id:user.id,p_expected_teacher_id:body.expectedTeacherId as string|null});
    if(error)return Response.json({error:error.message},{status:error.code==="40001"?409:500});
    if(!removed)return Response.json({error:"Instructor assignment not found. Refresh the list."},{status:404});
    return Response.json({ ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not remove instructor.";
    await logServerError(createSupabaseServiceClient(), {
      source: "programs.instructors.delete",
      message,
      context: { ...(await params) },
    });
    return Response.json({ error: message }, { status: 500 });
  }
}
