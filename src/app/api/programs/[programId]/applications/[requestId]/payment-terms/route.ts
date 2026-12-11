import { requireProgramApplicationDecisionAccess } from "@/lib/programs/auth";
import { createSupabaseServiceClient } from "@/lib/supabase/service";

export async function GET(request: Request, { params }: { params: Promise<{ programId: string; requestId: string }> }) {
  try {
    const { programId, requestId } = await params;
    const token = request.headers.get("authorization")?.replace(/^Bearer /, "");
    if (!token) return Response.json({ error: "Not authenticated." }, { status: 401 });
    const db = createSupabaseServiceClient();
    const { data: { user }, error } = await db.auth.getUser(token);
    if (error || !user) return Response.json({ error: "Not authenticated." }, { status: 401 });
    const access = await requireProgramApplicationDecisionAccess(db, programId, user.id);
    if (!access.ok) return Response.json({ error: access.error }, { status: access.status });
    const application = await db.from("enrollment_requests").select("payment_terms_id").eq("id", requestId).eq("program_id", programId).maybeSingle();
    if (application.error) throw application.error;
    if (!application.data) return Response.json({ error: "Application not found." }, { status: 404 });
    if (!application.data.payment_terms_id) return Response.json({ openingTuition: null }, { headers: { "Cache-Control": "private, no-store" } });
    const terms = await db.from("program_payment_terms").select("opening_tuition").eq("id", application.data.payment_terms_id).eq("program_id", programId).maybeSingle();
    if (terms.error || !terms.data) throw new Error("Payment terms could not be loaded.");
    return Response.json({ openingTuition: terms.data.opening_tuition }, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return Response.json({ error: "Payment terms could not be loaded. Reopen the application to retry." }, { status: 500 });
  }
}
