import { createSupabaseServiceClient } from "@/lib/supabase/service";
import { authorizeSupportView, SupportAccessError, supportHeaders, supportUuid } from "@/lib/support-view/access";
import { loadSupportSnapshot } from "@/lib/support-view/snapshot";
import { loadSupportPortal } from "@/lib/support-view/portal-data";
import { ownedFamilySubscriptions, verifiedFamilySubscription, familyStripeOptions, canUpdateMethod } from "@/lib/finance/family-payments";
import { checkStripeBilling } from "@/lib/finance/check-stripe-billing";
import { getStripe } from "@/lib/stripe/server";
import type { SupportPayments } from "@/lib/support-view/types";

export const runtime = "nodejs";
export const maxDuration = 60;

// GET only. Support viewing never creates payment links, checkout sessions,
// receipts, notification state, audit events, or target-user auth sessions.
export async function GET(request: Request, { params }: { params: Promise<{ slug: string; profileId: string }> }) {
  try {
    const { slug, profileId } = await params;
    const db = createSupabaseServiceClient();
    const context = await authorizeSupportView(db, request, slug, profileId);
    if (new URL(request.url).searchParams.get("portal") === "1") return Response.json(await loadSupportPortal(db, context), { headers: supportHeaders });
    const programId = new URL(request.url).searchParams.get("programId");
    if (!programId) return Response.json(await loadSupportSnapshot(db, context), { headers: supportHeaders });
    if (!supportUuid(programId)) throw new SupportAccessError("Invalid class selection.", 400);
    const program = await db.from("programs").select("id,title,schedule_timezone").eq("id", programId).eq("mosque_id", context.mosque.id).maybeSingle();
    if (program.error) throw new Error("Could not verify the class.");
    if (!program.data) throw new SupportAccessError("Class not found in this masjid.", 404);
    const readKind=new URL(request.url).searchParams.get("financeRead");
    if(readKind) {
      if(context.profile.account_type!=="teacher") throw new SupportAccessError("Teacher account required.",403);
      const raw=new URL(request.url).searchParams.get("payload")||"{}";
      if(raw.length>4096)throw new SupportAccessError("Invalid read.",400);
      const payload=JSON.parse(raw);
      const capability=readKind==="student-activity"&&payload.scope==="application"?"can_view_program_applications":"can_manage_program_finances";
      const allowed=await db.rpc(capability,{check_program_id:programId,check_profile_id:profileId});
      if(allowed.error||allowed.data!==true)throw new SupportAccessError("This teacher cannot view class finances.",403);
      if(!["billing-check","invoice-history","payment-standing","student-activity"].includes(readKind))throw new SupportAccessError("Read unavailable.",400);
      const body=readKind==="billing-check"?{month:payload.month}:{studentProfileId:payload.studentProfileId,invoiceId:payload.invoiceId,financeEventId:payload.financeEventId,scope:payload.scope};
      const forwarded=new Request(request.url,{method:"POST",headers:{authorization:request.headers.get("authorization")||"","content-type":"application/json"},body:JSON.stringify(body)});
      // Only these audited read handlers are reachable. The real admin
      // identity remains unchanged; the target's permission was checked above.
      const handler=readKind==="billing-check"?await import("@/app/api/programs/[programId]/finance/billing-check/route")
        :readKind==="invoice-history"?await import("@/app/api/programs/[programId]/finance/invoice-history/route")
        :readKind==="student-activity"?await import("@/app/api/programs/[programId]/student-activity/route")
        :await import("@/app/api/programs/[programId]/finance/payment-standing/route");
      const response=await handler.POST(forwarded,{params:Promise.resolve({programId})});
      return Response.json(await response.json(),{status:response.status,headers:supportHeaders});
    }
    const rows = (await ownedFamilySubscriptions(db, programId, profileId)).filter(row => row.mosque_id === context.mosque.id);
    const ids = rows.flatMap(row => row.student_profile_id ? [row.student_profile_id] : []);
    const students = ids.length ? await db.from("profiles").select("id,full_name").in("id", ids) : { data: [], error: null };
    if (students.error) throw new Error("Could not load family payments.");
    const deadline = Date.now() + 25_000;
    const entries: SupportPayments["entries"] = [];
    let cursor = 0;
    await Promise.all(Array.from({ length: Math.min(4, rows.length) }, async () => {
      while (cursor < rows.length) {
        const row = rows[cursor++];
        const name = students.data?.find(student => student.id === row.student_profile_id)?.full_name || "Student";
        if (!row.stripe_subscription_id) {
          entries.push({ id: row.id, name, status: row.payment_waived ? "Payment waived" : "No recurring subscription", bills: [], canUpdate: false });
          continue;
        }
        try {
          const sub = await verifiedFamilySubscription(row);
          const check = await checkStripeBilling(getStripe(), sub.id, familyStripeOptions(row), deadline);
          entries.push({ id: row.id, name, status: sub.status, check, bills: check.bills, canUpdate: canUpdateMethod(sub.status) });
        } catch {
          entries.push({ id: row.id, name, status: "Could not check payments", error: true, bills: [], canUpdate: false });
        }
      }
    }));
    return Response.json({ title: program.data.title, timeZone: program.data.schedule_timezone || "UTC", entries } satisfies SupportPayments, { headers: supportHeaders });
  } catch (error) {
    return Response.json({ error: error instanceof SupportAccessError ? error.message : "Support view could not be loaded. Try again." }, { status: error instanceof SupportAccessError ? error.status : 503, headers: supportHeaders });
  }
}
