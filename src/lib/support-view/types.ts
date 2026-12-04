import type { Database } from "@/lib/supabase/types";
import type { BillingCheck } from "@/lib/finance/billing-check";

type Row<T extends keyof Database["public"]["Tables"]> = Database["public"]["Tables"][T]["Row"];
export type SupportProfile = Pick<Row<"profiles">, "id" | "full_name" | "email" | "phone_number" | "account_type" | "date_of_birth" | "gender">;
export type SupportProgram = Pick<Row<"programs">, "id" | "title" | "summary" | "description" | "thumbnail_url" | "location" | "schedule" | "schedule_notes" | "schedule_timezone" | "is_paid" | "is_ongoing" | "price_monthly_cents" | "price_annual_cents" | "accepting_applications" | "publication_status" | "lifecycle_status" | "is_active" | "age_range_text" | "audience_gender">;
export type SupportRequest = Pick<Row<"enrollment_requests">, "id" | "program_id" | "student_profile_id" | "status" | "requested_at" | "reviewed_at" | "review_note" | "decision_note" | "payment_type" | "approved_price_monthly_cents" | "approved_price_annual_cents" | "payment_bypassed" | "payment_bypass_external" | "admission_completed_at">;
export type SupportEnrollment = Pick<Row<"enrollments">, "id" | "program_id" | "student_profile_id" | "program_track_id" | "status" | "created_at">;
export type SupportTrack = Pick<Row<"program_tracks">, "id" | "program_id" | "name" | "schedule" | "location" | "is_active">;
export type SupportMessage = { id: string; programId: string; studentId?: string; kind: "announcement" | "note" | "application" | "withdrawal"; title: string; message: string; createdAt: string; unread: boolean; requestId?: string };
export type SupportSnapshot = {
  mosque: { id: string; name: string; slug: string };
  profile: SupportProfile;
  children: SupportProfile[];
  programs: SupportProgram[];
  enrollments: SupportEnrollment[];
  requests: SupportRequest[];
  subscriptions: Array<{ program_id: string | null; student_profile_id: string | null; status: string }>;
  tracks: SupportTrack[];
  enrollmentTracks: Array<{ enrollment_id: string; program_track_id: string }>;
  messages: SupportMessage[];
  inboxLimited: boolean;
};
export type SupportPayments = { title: string; timeZone: string; entries: Array<{ id: string; name: string; status: string; error?: boolean; canUpdate: boolean; check?: BillingCheck; bills: BillingCheck["bills"] }> };
