import { requireProgramFinanceAccess } from "@/lib/finance/auth";
import { loadPaymentStanding } from "@/lib/finance/payment-standing";
import { createSupabaseServiceClient } from "@/lib/supabase/service";

export const runtime = "nodejs";
export const maxDuration = 60;
export async function POST(request: Request, { params }: { params: Promise<{ programId: string }> }) {
  const headers = { "Cache-Control": "private, no-store" };
  const token = request.headers.get("authorization")?.replace(/^Bearer /, "");
  if (!token) return Response.json({ error: "Sign in required." }, { status: 401, headers });
  try {
    const db = createSupabaseServiceClient();
    const { data: { user }, error } = await db.auth.getUser(token);
    if (error || !user) return Response.json({ error: "Sign in required." }, { status: 401, headers });
    const { programId } = await params;
    const access = await requireProgramFinanceAccess(db, programId, user.id);
    if (!access.ok) return Response.json({ error: access.error }, { status: access.status, headers });
    const { studentProfileId } = await request.json();
    if (typeof studentProfileId !== "string" || !/^[0-9a-f-]{36}$/i.test(studentProfileId)) return Response.json({ error: "Choose a student." }, { status: 400, headers });
    const result = await loadPaymentStanding(db, programId, studentProfileId);
    return Response.json({ standing: result.standing }, { headers });
  } catch {
    return Response.json({ error: "Could not verify payment details. Try again." }, { status: 503, headers });
  }
}
