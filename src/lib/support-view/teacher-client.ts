import type { PortalBundle, PortalRow } from "./portal-types";
import { scheduleResponseKey, scheduleResponseNotice, scheduleResponseOutcome } from "@/lib/programs/schedule-response";

// Build the same read models consumed by the production teacher components.
// Data is already scoped to this teacher on the server; unknown RPCs fail closed.
export function teacherSnapshot(
  bundle: PortalBundle,
  name: string,
  args: Record<string, unknown>,
) {
  const t = (name: string) => bundle.tables[name] ?? [],
    profile = bundle.profile,
    userId = profile.id;
  const programs = t("programs"),
    p = programs.find(
      (p) => p.id === (args.p_program_id ?? args.check_program_id),
    );
  const assignments = t("program_teachers").filter(
    (a) => a.teacher_profile_id === userId,
  );
  const director = (p: PortalRow) =>
    p.director_profile_id === userId ||
    p.teacher_profile_id === userId ||
    assignments.some((a) => a.program_id === p.id && a.role === "director");
  const can = (flag: string, program = p) => {
    if (!program) return false;
    const verified = t("support_teacher_capabilities").find(
      (c) => c.program_id === program.id,
    );
    if (verified) return verified[flag] === true;
    return Boolean(
      (flag !== "can_manage_finances" && director(program)) ||
        assignments.some(
          (a) =>
            a.program_id === program.id &&
            (a[flag] === true ||
              (flag === "can_view_applications" &&
                a.can_decide_applications === true)),
        ),
    );
  };
  const of = (name: string) => t(name).filter((r) => r.program_id === p?.id);
  const people = t("profiles"),
    tracks = of("program_tracks"),
    enrollments = of("enrollments"),
    requests = of("enrollment_requests");
  const scheduleResponses = t("program_track_switch_requests").flatMap(c => {
    const program = programs.find(p => p.id === c.program_id);
    if (!program || !director(program)) return [];
    const source = { id: String(c.id), status: String(c.status), effective_at: c.effective_at ? String(c.effective_at) : null, change_details: c.change_details };
    const outcome = scheduleResponseOutcome(source);
    if (!outcome) return [];
    const details = c.change_details as Record<string, unknown>;
    const enrollment = t("enrollments").find(e => e.id === c.enrollment_id);
    const superseded = t("program_track_switch_requests").some(later => {
      const d = later.change_details as Record<string, unknown> | null;
      return later.id !== c.id && later.enrollment_id === c.enrollment_id && ["scheduled", "applied"].includes(String(later.status)) && d?.attendanceAppliedAt && Date.parse(String(d.attendanceAppliedAt)) > Date.parse(String(c.decided_at || c.requested_at));
    });
    const unresolved = enrollment?.status === "active" && !superseded;
    const notice = scheduleResponseNotice(source, outcome);
    const needsAction = unresolved && (outcome === "review" || (outcome === "declined" && details.attendanceOnAcceptance === true));
    const createdAt = String((outcome === "review" && details.errorAt) || (outcome === "switched" && details.attendanceAppliedAt) || c.decided_at || c.requested_at);
    if (!needsAction && Date.parse(createdAt) < Date.now() - 90 * 86400000) return [];
    return [{ key: scheduleResponseKey(String(c.id), outcome), kind: "schedule", programId: c.program_id, studentId: c.student_profile_id, requestId: c.id,
      title: notice.title, classTitle: program.title,
      message: outcome === "declined" && details.attendanceOnAcceptance && !unresolved ? "Departure or a later schedule change has resolved this response." : outcome === "review" && !unresolved ? "This enrollment is no longer active." : notice.message,
      createdAt, needsAction, destination: `/teacher/classes/${c.program_id}/finances?studentId=${c.student_profile_id}${outcome === "review" ? `&scheduleChangeId=${c.id}` : ""}&from=schedule-response&scheduleResponse=${outcome}` }];
  });
  const capabilities = {
    canViewStudentRecords: can("can_view_student_records"),
    canManageEnrollments: can("can_manage_enrollments"),
    canViewApplications: can("can_view_applications"),
    canDecideApplications: can("can_decide_applications"),
    canManageFinances: can("can_manage_finances"),
  };
  const permissionRPCs: Record<string, string> = {
    can_view_program_student_records: "can_view_student_records",
    can_manage_program_enrollments: "can_manage_enrollments",
    can_view_program_applications: "can_view_applications",
    can_decide_program_applications: "can_decide_applications",
    can_manage_program_finances: "can_manage_finances",
    can_edit_program_details: "can_edit_class",
    can_announce_program: "can_announce",
    can_send_program_direct_invitations: "can_send_direct_invitations",
  };
  if (name in permissionRPCs) return can(permissionRPCs[name]);
  if (name === "is_program_director" || name === "can_manage_program")
    return Boolean(p && director(p));
  if (name === "get_teacher_programs_snapshot")
    return {
      error: null,
      accountType: "teacher",
      mosqueId: t("mosques")[0]?.id,
      programs,
      assignments,
      memberships: t("mosque_memberships"),
      tracks: t("program_tracks"),
      activeEnrollments: t("enrollments").filter((e) => e.status === "active"),
      pendingRequests: t("enrollment_requests").filter(
        (r) => r.status === "pending",
      ),
      instructorRows: t("support_instructor_counts").flatMap((r) =>
        Array.from({ length: Number(r.count) }, () => ({
          program_id: r.program_id,
        })),
      ),
      sessions: t("program_sessions"),
      links: t("program_track_sessions"),
    };
  if (name === "get_class_action_counts")
    return Object.fromEntries(
      programs.map((p) => [
        p.id,
        {
          applications: t("enrollment_requests").filter(
            (r) => r.program_id === p.id && r.status === "pending",
          ).length,
          pendingApplications: t("enrollment_requests").filter(
            (r) => r.program_id === p.id && r.status === "pending",
          ).length,
          pendingWithdrawals: t("withdrawal_requests").filter(
            (r) => r.program_id === p.id && r.status === "pending",
          ).length,
        },
      ]),
    );
  if (name === "get_teacher_inbox_snapshot")
    return {
      currentUserId: userId,
      programs,
      activeProgramId: args.p_selected_program_id ?? programs[0]?.id,
      directorProgramIds: programs.filter(director).map((p) => p.id),
      announcements: t("program_announcements"),
      requests: t("enrollment_requests").filter((r) =>
        can(
          "can_view_applications",
          programs.find((p) => p.id === r.program_id),
        ),
      ),
      withdrawals: t("withdrawal_requests"),
      instructorEventRows: t("program_instructor_events"),
      instructorRows: t("program_teachers"),
      trackRows: t("program_tracks"),
      trackSwitchRows: t("program_track_switch_requests"),
      scheduleResponseItems: scheduleResponses,
      students: people,
      parents: people,
      authors: people,
      instructorProfiles: people,
      subscriptions: t("program_subscriptions"),
      requestTrackLinks: t("enrollment_request_tracks"),
    };
  if (name === "get_notification_counts")
    return {
      announcementCount: 0,
      noteCount: 0,
      requestCount: t("enrollment_requests").filter(
        (r) => r.status === "pending",
      ).length + scheduleResponses.filter(i => i.needsAction || !t("teacher_notification_state").some(s => s.notification_key === i.key && (s.seen_at || s.dismissed_at))).length,
      actionRequired: scheduleResponses.some(i => i.needsAction),
    };
  if (!p) return undefined;
  const common = {
    error: null,
    program: p,
    mosque: t("mosques")[0],
    tracks,
    profiles: people,
    ...capabilities,
  };
  if (name === "get_teacher_roster_snapshot")
    return {
      ...common,
      enrollments,
      waitlist: requests.filter((r) => r.status === "waitlisted"),
      sessions: of("program_sessions"),
      trackSessions: t("program_track_sessions"),
      enrollmentTracks: t("enrollment_tracks"),
      subscriptions: of("program_subscriptions"),
      completedRequests: requests.filter((r) => r.admission_completed_at),
      completedRequestTracks: t("enrollment_request_tracks"),
      links: t("parent_child_links"),
      parents: people,
    };
  if (name === "get_program_finances_snapshot")
    return {
      ...common,
      hasAccess: capabilities.canManageFinances,
      enrollments,
      requests,
      subscriptions: of("program_subscriptions"),
      paymentTerms: of("program_payment_terms"),
      auditEvents: of("program_finance_audit_events"),
      links: t("parent_child_links"),
    };
  if (
    name === "get_program_finance_overview" &&
    capabilities.canManageFinances
  ) {
    const payments = of("program_payments"),
      subscriptions = of("program_subscriptions").filter((s) =>
        enrollments.some(
          (e) =>
            e.student_profile_id === s.student_profile_id &&
            e.status === "active",
        ),
      );
    const active = subscriptions.filter((s) =>
      ["active", "trialing", "past_due"].includes(String(s.status)),
    );
    const month = (date: unknown) =>
      new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/Edmonton",
        year: "numeric",
        month: "2-digit",
      })
        .format(new Date(String(date)))
        .slice(0, 7);
    const currentMonth = month(new Date().toISOString());
    const monthly = new Map<string, number>();
    for (const payment of payments) {
      const key = month(payment.paid_at);
      monthly.set(key, (monthly.get(key) || 0) + Number(payment.amount_cents));
    }
    return {
      error: null,
      hasAccess: true,
      paymentRecordCount: payments.length,
      totalCollectedCents: payments.reduce(
        (n, p) => n + Number(p.amount_cents),
        0,
      ),
      collectedThisMonthCents: payments
        .filter((p) => month(p.paid_at) === currentMonth)
        .reduce((n, p) => n + Number(p.amount_cents), 0),
      activePaidSubscriptions: active.filter((s) => s.stripe_subscription_id)
        .length,
      projectedMonthlyCents: active
        .filter((s) => !s.payment_waived)
        .reduce(
          (n, s) =>
            n +
            (s.payment_type === "monthly"
              ? Number(s.amount_cents)
              : s.payment_type === "annual"
                ? Math.round(Number(s.amount_cents) / 12)
                : 0),
          0,
        ),
      needsAttention: subscriptions.filter((s) =>
        ["past_due", "unpaid", "incomplete", "incomplete_expired"].includes(
          String(s.status),
        ),
      ).length,
      waivedStudents: subscriptions.filter(
        (s) => s.payment_waived || s.payment_type === "waived",
      ).length,
      activeStudents: enrollments.filter((e) => e.status === "active").length,
      pendingApplications: requests.filter((r) => r.status === "pending")
        .length,
      waitlistedStudents: requests.filter((r) => r.status === "waitlisted")
        .length,
      currency: payments[0]?.currency || "cad",
      launchedAt: p.start_date || p.created_at,
      reportingEndsAt: new Date().toISOString(),
      monthlyRevenue: [...monthly]
        .sort()
        .map(([month, amountCents]) => ({ month, amountCents })),
    };
  }
  if (
    name === "get_program_finance_transactions" &&
    capabilities.canManageFinances
  ) {
    const selected = args.p_month ? String(args.p_month).slice(0, 7) : null;
    const query = String(args.p_search || "").toLocaleLowerCase();
    const entries = of("program_payments")
      .map((payment) => {
        const student = people.find((p) => p.id === payment.student_profile_id);
        const parentId = t("parent_child_links").find(
          (l) => l.child_profile_id === student?.id,
        )?.parent_profile_id;
        return {
          id: payment.id,
          studentProfileId: payment.student_profile_id,
          studentName: student?.full_name || "Student",
          parentName: people.find((p) => p.id === parentId)?.full_name || null,
          amountCents: payment.amount_cents,
          currency: payment.currency,
          paidAt: payment.paid_at,
        };
      })
      .filter(
        (e) =>
          (!selected ||
            new Intl.DateTimeFormat("en-CA", {
              timeZone: String(p.schedule_timezone || "UTC"),
              year: "numeric",
              month: "2-digit",
            })
              .format(new Date(String(e.paidAt)))
              .slice(0, 7) === selected) &&
          (!query ||
            `${e.studentName} ${e.parentName || ""}`
              .toLocaleLowerCase()
              .includes(query)),
      )
      .sort((a, b) => String(b.paidAt).localeCompare(String(a.paidAt)));
    const offset = Math.max(0, Number(args.p_offset) || 0),
      limit = Math.min(100, Math.max(1, Number(args.p_limit) || 30));
    return {
      month: selected,
      total: entries.length,
      entries: entries.slice(offset, offset + limit),
    };
  }
  if (name === "get_program_applications_snapshot")
    return {
      ...common,
      canView: capabilities.canViewApplications,
      canDecide: capabilities.canDecideApplications,
      requests: capabilities.canViewApplications ? requests : [],
      subscriptions: of("program_subscriptions"),
      auditEvents: of("program_finance_audit_events"),
      switchRequests: of("program_track_switch_requests"),
      requestTrackLinks: t("enrollment_request_tracks"),
    };
  if (name === "get_teacher_announcements_snapshot")
    return {
      ...common,
      announcements: of("program_announcements"),
      authors: people,
      receipts: t("program_announcement_receipts"),
      readers: people,
    };
  if (name === "get_program_staff_snapshot")
    return {
      isDirector: director(p),
      assignments: of("program_teachers"),
      inactiveEvents: of("program_instructor_events").filter(
        (r) => r.event_type === "resigned",
      ),
      profiles: people,
    };
  if (name === "get_program_detail_snapshot")
    return {
      ...common,
      accountType: "teacher",
      selfProfile: profile,
      isStaffForProgram: true,
      isTeacher: true,
      teacher: people.find(
        (person) =>
          person.id === (p.director_profile_id ?? p.teacher_profile_id),
      ),
      details: of("program_details")[0] ?? null,
      media: [],
      sessions: of("program_sessions"),
      trackSessions: t("program_track_sessions"),
    };
  return undefined;
}
