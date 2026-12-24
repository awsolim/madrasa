type AuditEvent = {
  id: string;
  program_id: string;
  student_profile_id: string | null;
  actor_profile_id: string | null;
  event_type: string;
  summary: string;
  metadata: unknown;
  created_at: string;
};

type ApplicationAttempt = {
  id: string;
  program_id: string;
  student_profile_id: string;
  parent_profile_id: string | null;
  status: string;
  payment_type: string | null;
  requested_at: string;
  payment_terms_id?: string | null;
  track_names?: string[];
};

type Person = { id: string; full_name: string | null; email: string | null };

export type StudentTimelineEvent = AuditEvent & {
  actor_name: string;
  context: string | null;
  application_number: number | null;
  synthetic?: boolean;
  details?: Array<{ label: string; value: string }>;
};

const applicationEventTypes = new Set([
  "application_approved", "application_rejected", "application_waitlisted", "application_reopened",
  "application_approval_cancelled", "application_payment_waived", "approved_price_changed",
  "application_deleted", "registration_cancelled_by_family", "registration_confirmed_no_payment",
  "payment_completed", "subscription_started",
  "return_invited", "return_invitation_cancelled", "return_completed",
]);

export function isApplicationTimelineEvent(eventType: string) {
  return applicationEventTypes.has(eventType) || eventType.startsWith("application_") || eventType.startsWith("registration_");
}

function eventMetadata(metadata: unknown) {
  return metadata && typeof metadata === "object" && !Array.isArray(metadata)
    ? metadata as Record<string, unknown>
    : {};
}

export function buildStudentTimeline(input: {
  events: AuditEvent[];
  applications: ApplicationAttempt[];
  people: Person[];
  scope: "application" | "finance";
  scheduleChanges?: Array<{ id: string; change_details: unknown }>;
  returnTerms?: Array<{ id: string; return_context: unknown; amount_cents: number | null; payment_type: string; opening_tuition: unknown }>;
  tracks?: Array<{ id: string; name: string }>;
}) {
  const applications = [...input.applications].sort((a, b) => a.requested_at.localeCompare(b.requested_at));
  const people = new Map(input.people.map((person) => [person.id, person]));
  const personName = (id: string | null | undefined, fallback: string) => {
    const person = id ? people.get(id) : null;
    return person?.full_name?.trim() || person?.email?.trim() || fallback;
  };
  const appNumber = new Map(applications.map((application, index) => [application.id, index + 1]));

  const submitted: StudentTimelineEvent[] = applications.map((application, index) => {
    const number = index + 1;
    const studentName = personName(application.student_profile_id, "the student");
    const submitterName = personName(application.parent_profile_id ?? application.student_profile_id, application.parent_profile_id ? "Parent or guardian" : studentName);
    const plan = application.payment_type === "annual" ? "Annual option" : application.payment_type === "monthly" ? "Monthly option" : "Payment option not recorded";
    return {
      id: `application-submitted:${application.id}`,
      program_id: application.program_id,
      student_profile_id: application.student_profile_id,
      actor_profile_id: application.parent_profile_id ?? application.student_profile_id,
      event_type: "application_submitted",
      summary: `${submitterName} submitted application #${number} for ${studentName}.`,
      metadata: { enrollmentRequestId: application.id },
      created_at: application.requested_at,
      actor_name: submitterName,
      context: `Application #${number} of ${applications.length} · ${plan} · Current outcome: ${application.status.replaceAll("_", " ")}`,
      application_number: number,
      synthetic: true,
    };
  });

  const recorded = input.events
    .filter((event) => {
      if (input.scope === "finance" || isApplicationTimelineEvent(event.event_type)) return true;
      return event.event_type === "manual_note" && typeof eventMetadata(event.metadata).enrollmentRequestId === "string";
    })
    .map((event): StudentTimelineEvent => {
      const metadata = eventMetadata(event.metadata);
      const exactRequestId = typeof metadata.enrollmentRequestId === "string" ? metadata.enrollmentRequestId : null;
      const application = applications.find((item) => item.id === exactRequestId)
        ?? (isApplicationTimelineEvent(event.event_type)
          ? [...applications].reverse().find((item) => item.requested_at <= event.created_at)
          : null);
      const number = application ? appNumber.get(application.id) ?? null : null;
      const details: Array<{ label: string; value: string }> = [];
      const add = (label: string, value: string | null | undefined) => { if (value) details.push({ label, value }); };
      const names = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && Boolean(item.trim())).join(", ") : "";
      const trackNames = (value: unknown) => names(Array.isArray(value) ? value.map(id => input.tracks?.find(track => track.id === id)?.name).filter(Boolean) : []);
      const money = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" }).format(value / 100) : null;
      const change = eventMetadata(input.scheduleChanges?.find(change => change.id === metadata.changeId)?.change_details);
      const stored = eventMetadata(metadata.details);
      const schedule = Object.keys(stored).length ? stored : change;
      add("From", names(schedule.fromNames) || trackNames(metadata.fromTrackIds));
      add("To", names(schedule.toNames) || trackNames(metadata.toTrackIds));
      if (Object.keys(schedule).length) {
        add(schedule.paymentType === "monthly" ? "Monthly tuition" : "Tuition", money(schedule.amountCents));
        const billingAt = metadata.billingStartsAt ?? metadata.effectiveAt;
        if (typeof billingAt === "string" && Number.isFinite(Date.parse(billingAt))) {
          try { add("Billing starts", new Intl.DateTimeFormat("en-CA", { dateStyle: "medium", timeZone: typeof schedule.timeZone === "string" ? schedule.timeZone : "UTC" }).format(new Date(billingAt))); } catch { /* Invalid historical timezone: omit rather than invent a date. */ }
        }
        if (schedule.attendanceOnAcceptance) add("Attendance", event.event_type === "transition_attendance_started" ? "Both-day attendance started" : "Starts when the family confirms");
      }
      const terms = input.returnTerms?.find(terms => terms.id === metadata.invitationTermsId);
      const returnContext = eventMetadata(metadata.returnContext);
      const returnSchedule = eventMetadata(returnContext.schedule ?? eventMetadata(terms?.return_context).schedule);
      const recordedTracks = names(returnSchedule.trackNames);
      if (event.event_type === "return_invited") {
        // Legacy events lack a selected-track snapshot. Only use the current
        // application when it still points to this exact invitation's terms.
        const sameInvitation = application?.payment_terms_id === metadata.invitationTermsId;
        add(recordedTracks ? "Schedule" : "Invitation schedule", recordedTracks || (sameInvitation ? names(application?.track_names) : ""));
        if (terms) {
          add(terms.payment_type === "monthly" ? "Monthly tuition" : "Tuition", money(terms.amount_cents));
          const opening = eventMetadata(terms.opening_tuition);
          add("Return month", typeof opening.month === "string" ? opening.month : null);
          add("Return-month tuition", money(opening.amountCents));
        }
      }
      if (!details.some(detail => ["From", "To", "Schedule", "Invitation schedule"].includes(detail.label))) add("Schedule", names(metadata.trackNames) || trackNames(metadata.trackIds));
      return {
        ...event,
        ...(input.scope === "application" && event.event_type === "return_invited" ? { metadata: { enrollmentRequestId: metadata.enrollmentRequestId, invitationTermsId: metadata.invitationTermsId } } : {}),
        actor_name: event.actor_profile_id ? personName(event.actor_profile_id, "Staff member") : "System",
        context: number ? `Application #${number} of ${applications.length}` : null,
        application_number: number,
        details,
      };
    });

  return [...submitted, ...recorded].sort((a, b) => b.created_at.localeCompare(a.created_at));
}
