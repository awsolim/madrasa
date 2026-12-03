import type { Database } from "@/lib/supabase/types";
import type { createSupabaseServiceClient } from "@/lib/supabase/service";
import { billingMonthBounds } from "@/lib/finance/billing-month";
import { reportAge, type ProgramReportType, type ReportTable } from "./program-report";

type DB = ReturnType<typeof createSupabaseServiceClient>;
type Table<K extends keyof Database["public"]["Tables"]> = Database["public"]["Tables"][K]["Row"];
type Program = Table<"programs">;
export type ReportFilters = { scope: "active" | "all"; stage: string; month: string | null };
export async function readReportPages<T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>, label: string) {
  const rows: T[] = [];
  for (let from = 0; from <= 20_000; from += 500) {
    const result = await page(from, from + 499);
    if (result.error) throw new Error(`Could not load ${label}. Try again.`);
    if (!result.data) throw new Error(`No response while loading ${label}. Try again.`);
    rows.push(...result.data);
    if (rows.length > 20_000) throw new Error("This report exceeds 20,000 records. Choose a shorter period.");
    if (result.data.length < 500) return rows;
  }
  throw new Error("Report is too large to export completely.");
}
const chunks = <T,>(items: T[]) => Array.from({ length: Math.ceil(items.length / 200) }, (_, index) => items.slice(index * 200, index * 200 + 200));
const name = (profile: Table<"profiles"> | undefined) => profile?.full_name || profile?.email || "Name unavailable";
const normalized = (value: string | null | undefined) => value ? value.replace(/_/g, " ") : null;
const cents = (value: number | null | undefined) => value == null ? null : value / 100;
const active = (status: string) => ["active", "enrolled"].includes(status);
const stage = (request: Table<"enrollment_requests">) => request.admission_completed_at ? "Enrolled" : request.status === "approved" ? "Awaiting enrollment" : normalized(request.status)!;

async function profilesFor(db: DB, ids: Array<string | null | undefined>) {
  const profiles = new Map<string, Table<"profiles">>();
  for (const batch of chunks([...new Set(ids.filter((id): id is string => Boolean(id)))])) {
    const result = await db.from("profiles").select("*").in("id", batch);
    if (result.error || !result.data) throw new Error("Could not load student or contact details. Try again.");
    for (const profile of result.data) profiles.set(profile.id, profile);
  }
  return profiles;
}

export async function loadProgramReport(db: DB, program: Program, type: ProgramReportType, filters: ReportFilters): Promise<ReportTable> {
  const base = { note: "Exported from Madrasa records.", emptyMessage: "No matching records." };
  if (type === "payment_history") {
    const timeZone = program.schedule_timezone || "UTC";
    const bounds = filters.month ? billingMonthBounds(filters.month, timeZone) : null;
    const payments = await readReportPages((from, to) => {
      let query = db.from("program_payments").select("*").eq("program_id", program.id).order("paid_at", { ascending: false }).order("id");
      if (bounds) query = query.gte("paid_at", new Date(bounds.start * 1000).toISOString()).lt("paid_at", new Date(bounds.end * 1000).toISOString());
      return query.range(from, to);
    }, "payments");
    const profiles = await profilesFor(db, payments.flatMap(payment => [payment.student_profile_id, payment.parent_profile_id]));
    return { ...base, title: "Payments received", scope: filters.month ?? "All recorded payments", note: "Recorded transactions only. Negative amounts are refunds; this report does not establish who owes tuition.", emptyMessage: "No recorded payments in this period.", totalKey: "amount", currencyKey: "currency",
      columns: [
        { key: "paidAt", title: "Payment date", kind: "datetime", width: 25 }, { key: "student", title: "Student", width: 28 },
        { key: "parent", title: "Parent", optional: true, width: 27 }, { key: "type", title: "Transaction", width: 15 },
        { key: "amount", title: "Amount", kind: "money", width: 15 }, { key: "currency", title: "Currency", width: 12 },
        { key: "receipt", title: "Receipt", kind: "link", optional: true, width: 18 },
        { key: "taxReceipt", title: "Tax receipt number", optional: true, width: 22 },
      ], rows: payments.map(payment => ({ paidAt: payment.paid_at, student: payment.student_profile_id ? name(profiles.get(payment.student_profile_id)) : "Unlinked payment", parent: payment.parent_profile_id ? name(profiles.get(payment.parent_profile_id)) : null, type: payment.amount_cents < 0 ? "Refund" : "Payment", amount: payment.amount_cents / 100, currency: payment.currency.toUpperCase(), receipt: payment.receipt_url, taxReceipt: payment.tax_receipt_number })) };
  }

  const requests = await readReportPages((from, to) => db.from("enrollment_requests").select("*").eq("program_id", program.id).order("requested_at", { ascending: false }).order("id").range(from, to), "applications");
  const tracks = type !== "finance_summary" ? await readReportPages((from, to) => db.from("program_tracks").select("*").eq("program_id", program.id).order("id").range(from, to), "tracks") : [];
  const tracksById = new Map(tracks.map(track => [track.id, track.name]));
  const requestTracks = new Map<string, string[]>();
  if (type !== "finance_summary") for (const batch of chunks(requests.map(request => request.id))) {
    const links = await readReportPages((from, to) => db.from("enrollment_request_tracks").select("*").in("enrollment_request_id", batch).order("enrollment_request_id").order("program_track_id").range(from, to), "application tracks");
    for (const link of links) requestTracks.set(link.enrollment_request_id, [...(requestTracks.get(link.enrollment_request_id) ?? []), link.program_track_id]);
  }
  const trackNames = (ids: string[]) => [...new Set(ids)].map(id => tracksById.get(id)).filter(Boolean).join(", ") || null;
  if (type === "applications") {
    const selected = requests.filter(request => filters.stage === "all" || (filters.stage === "awaiting" ? stage(request) === "Awaiting enrollment" : filters.stage === "enrolled" ? Boolean(request.admission_completed_at) : !request.admission_completed_at && request.status === filters.stage));
    const profiles = await profilesFor(db, selected.flatMap(request => [request.student_profile_id, request.parent_profile_id, request.reviewed_by]));
    return { ...base, title: "Applications", scope: filters.stage === "all" ? "All applications" : `${filters.stage} applications`, emptyMessage: "No applications match this status.",
      columns: [
        { key: "student", title: "Student", width: 28 }, { key: "status", title: "Status", width: 24 }, { key: "tracks", title: "Tracks", optional: true, width: 30 },
        { key: "parent", title: "Parent", optional: true, width: 27 }, { key: "phone", title: "Contact phone", width: 22 }, { key: "email", title: "Contact email", width: 34 },
        { key: "requestedAt", title: "Applied", kind: "datetime", width: 25 }, { key: "reviewedAt", title: "Reviewed", kind: "datetime", optional: true, width: 25 },
        { key: "reviewer", title: "Reviewed by", optional: true, width: 26 }, { key: "completedAt", title: "Enrolled", kind: "datetime", optional: true, width: 25 },
        { key: "note", title: "Review note", optional: true, width: 45 },
      ], rows: selected.map(request => {
        const student = profiles.get(request.student_profile_id), parent = request.parent_profile_id ? profiles.get(request.parent_profile_id) : undefined;
        const contact = parent ?? student;
        return { student: name(student), status: stage(request), tracks: trackNames([...(requestTracks.get(request.id) ?? []), ...(request.program_track_id ? [request.program_track_id] : [])]), parent: parent ? name(parent) : null, phone: contact?.phone_number ?? null, email: contact?.email ?? null, requestedAt: request.requested_at, reviewedAt: request.reviewed_at, reviewer: request.reviewed_by ? name(profiles.get(request.reviewed_by)) : null, completedAt: request.admission_completed_at, note: request.review_note || request.decision_note || null };
      }) };
  }

  const enrollments = await readReportPages((from, to) => db.from("enrollments").select("*").eq("program_id", program.id).order("created_at").order("id").range(from, to), "enrollments");
  const selected = enrollments.filter(enrollment => filters.scope === "all" || active(enrollment.status));
  const latestRequest = (student: string) => requests.find(request => request.student_profile_id === student);
  const parentLinks: Table<"parent_child_links">[] = [];
  for (const batch of chunks(selected.map(enrollment => enrollment.student_profile_id))) {
    parentLinks.push(...await readReportPages((from, to) => db.from("parent_child_links").select("*").eq("mosque_id", program.mosque_id).in("child_profile_id", batch).order("id").range(from, to), "family contacts"));
  }
  const parentFor = (student: string) => latestRequest(student)?.parent_profile_id ?? parentLinks.find(link => link.child_profile_id === student)?.parent_profile_id ?? null;
  const profiles = await profilesFor(db, selected.flatMap(enrollment => [enrollment.student_profile_id, parentFor(enrollment.student_profile_id)]));
  if (type === "students") {
    const enrollmentTracks = new Map<string, string[]>();
    for (const batch of chunks(selected.map(enrollment => enrollment.id))) {
      const links = await readReportPages((from, to) => db.from("enrollment_tracks").select("*").in("enrollment_id", batch).order("enrollment_id").order("program_track_id").range(from, to), "enrollment tracks");
      for (const link of links) enrollmentTracks.set(link.enrollment_id, [...(enrollmentTracks.get(link.enrollment_id) ?? []), link.program_track_id]);
    }
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Edmonton" });
    return { ...base, title: "Student roster", scope: filters.scope === "active" ? "Active students" : "All enrollment records", emptyMessage: "No students match this enrollment filter.",
      columns: [{ key: "student", title: "Student", width: 28 }, { key: "age", title: "Age", kind: "number", width: 8 }, { key: "gender", title: "Gender", width: 12 }, { key: "tracks", title: "Tracks", optional: true, width: 30 }, { key: "status", title: "Enrollment", width: 18 }, { key: "joined", title: "Joined", kind: "datetime", width: 25 }, { key: "parent", title: "Parent", optional: true, width: 27 }, { key: "phone", title: "Contact phone", width: 22 }, { key: "email", title: "Contact email", width: 34 }],
      rows: selected.map(enrollment => {
        const student = profiles.get(enrollment.student_profile_id), parentId = parentFor(enrollment.student_profile_id), parent = parentId ? profiles.get(parentId) : undefined;
        const request = latestRequest(enrollment.student_profile_id);
        // Explicit enrollment links win; an old application must not add obsolete tracks.
        const ids = enrollmentTracks.get(enrollment.id)?.length ? enrollmentTracks.get(enrollment.id)! : enrollment.program_track_id ? [enrollment.program_track_id] : request ? [...(requestTracks.get(request.id) ?? []), ...(request.program_track_id ? [request.program_track_id] : [])] : [];
        const contact = parent ?? student;
        return { student: name(student), age: reportAge(student?.date_of_birth, student?.age, today), gender: normalized(student?.gender), tracks: trackNames(ids), status: normalized(enrollment.status), joined: enrollment.created_at, parent: parent ? name(parent) : null, phone: contact?.phone_number ?? null, email: contact?.email ?? null };
      }).sort((a, b) => a.student.localeCompare(b.student)) };
  }

  const [terms, subscriptions] = await Promise.all([
    readReportPages((from, to) => db.from("program_payment_terms").select("*").eq("program_id", program.id).order("created_at", { ascending: false }).order("id").range(from, to), "payment plans"),
    readReportPages((from, to) => db.from("program_subscriptions").select("*").eq("program_id", program.id).order("updated_at", { ascending: false }).order("id").range(from, to), "subscriptions"),
  ]);
  return { ...base, title: "Payment plans", scope: filters.scope === "active" ? "Active students" : "All enrollment records", note: "Agreed arrangements and locally recorded subscription status. Use Billing to verify monthly payment standing.", emptyMessage: "No students match this enrollment filter.",
    columns: [{ key: "student", title: "Student", width: 28 }, { key: "parent", title: "Parent", optional: true, width: 27 }, { key: "enrollment", title: "Enrollment", width: 18 }, { key: "plan", title: "Payment plan", width: 22 }, { key: "amount", title: "Agreed fee", kind: "money", width: 15 }, { key: "currency", title: "Currency", width: 12 }, { key: "status", title: "Subscription status", width: 22 }, { key: "next", title: "Recorded period end", kind: "datetime", optional: true, width: 25 }],
    rows: selected.map(enrollment => {
      const history = terms.filter(term => term.student_profile_id === enrollment.student_profile_id);
      const term = history.find(term => term.enrollment_id === enrollment.id && !["superseded", "cancelled", "ended"].includes(term.status)) ?? history.find(term => !["superseded", "cancelled", "ended"].includes(term.status));
      const sub = subscriptions.find(sub => sub.student_profile_id === enrollment.student_profile_id);
      const request = latestRequest(enrollment.student_profile_id);
      const external = Boolean(request?.payment_bypassed && request.payment_bypass_external);
      const waived = Boolean(request?.payment_bypassed || sub?.payment_waived || term?.payment_type === "waived");
      const free = !program.is_paid || term?.payment_type === "free";
      const plan = external ? "Paid externally" : waived ? "Waived" : free ? "Free" : normalized(term?.payment_type ?? sub?.payment_type) ?? "Not recorded";
      const amount = waived || free ? 0 : cents(term?.amount_cents ?? sub?.amount_cents);
      const parent = parentFor(enrollment.student_profile_id);
      return { student: name(profiles.get(enrollment.student_profile_id)), parent: parent ? name(profiles.get(parent)) : null, enrollment: normalized(enrollment.status), plan, amount, currency: (term?.currency ?? sub?.currency ?? "cad").toUpperCase(), status: normalized(sub?.status) ?? (waived || free ? "Not required" : "Not linked"), next: term?.current_period_end ?? sub?.current_period_end ?? null };
    }).sort((a, b) => a.student.localeCompare(b.student)) };
}
