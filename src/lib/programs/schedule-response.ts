export type ScheduleResponseOutcome = "switched" | "declined" | "review";
export type ScheduleResponseSource = {
  id: string; status: string; effective_at?: string | null;
  change_details: unknown;
};

/** A response is not a successful switch until attendance has actually changed. */
export function scheduleResponseOutcome(change: ScheduleResponseSource): ScheduleResponseOutcome | null {
  const d = change.change_details as Record<string, unknown> | null;
  if (!d) return null;
  if (change.status === "review" || (change.status === "processing" && d.error)) return "review";
  if (change.status === "declined") return "declined";
  if ((d.attendanceAppliedAt && ["scheduled", "applied"].includes(change.status)) || change.status === "applied") return "switched";
  return null;
}

export const scheduleResponseKey = (id: string, outcome: ScheduleResponseOutcome) => `schedule-response:${id}:${outcome}`;

export function scheduleResponseNotice(change: ScheduleResponseSource, outcome: ScheduleResponseOutcome) {
  const d = change.change_details as Record<string, unknown>;
  const name = String(d.studentName || "Student");
  const bothDays = d.attendanceOnAcceptance === true;
  if (outcome === "declined") return {
    title: `${name} ${bothDays ? "won’t continue on both days" : "declined the schedule change"}`,
    message: bothDays ? "Contact the family to arrange withdrawal and stop future billing. Enrollment and billing are still active." : "The current schedule and billing are unchanged.",
    actionLabel: "View student",
  };
  if (outcome === "review") return {
    title: `${name}’s schedule change needs review`,
    message: "The change could not be completed. Review the schedule change in the student’s file before taking further action.",
    actionLabel: "Review change",
  };
  const tuition = new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" }).format(Number(d.amountCents || 0) / 100);
  const date = change.effective_at ? new Intl.DateTimeFormat("en-CA", { timeZone: String(d.timeZone || "UTC"), year: "numeric", month: "long", day: "numeric" }).format(new Date(change.effective_at)) : null;
  return {
    title: `${name} ${bothDays ? "has switched to both days" : "has switched schedules"}`,
    message: bothDays
      ? `Saturday and Sunday attendance is now active. ${d.priceChanged && date ? `Monthly tuition will change to ${tuition} on ${date}.` : "Tuition is unchanged."}`
      : `The new schedule is active: ${(Array.isArray(d.toNames) ? d.toNames : []).join(", ")}.`,
    actionLabel: "View student",
  };
}
