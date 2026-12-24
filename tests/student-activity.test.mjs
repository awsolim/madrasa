import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const source = readFileSync(new URL("../src/lib/student-timeline.ts", import.meta.url), "utf8");
const output = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const exports = {};
new Function("exports", output)(exports);
const { buildStudentTimeline } = exports;

const programId = "program";
const studentId = "student";
const applications = [
  { id: "request-1", program_id: programId, student_profile_id: studentId, parent_profile_id: "parent", status: "rejected", payment_type: "monthly", requested_at: "2026-08-10T10:00:00Z" },
  { id: "request-2", program_id: programId, student_profile_id: studentId, parent_profile_id: "parent", status: "approved", payment_type: "annual", requested_at: "2026-08-20T10:00:00Z" },
];
const people = [
  { id: studentId, full_name: "Zach", email: "zach@example.test" },
  { id: "parent", full_name: "Anas", email: "anas@example.test" },
  { id: "director", full_name: "Director", email: "director@example.test" },
];

test("reconstructs historical application submissions and labels each decision attempt", () => {
  const events = buildStudentTimeline({
    scope: "application", applications, people,
    events: [
      { id: "reject-1", program_id: programId, student_profile_id: studentId, actor_profile_id: "director", event_type: "application_rejected", summary: "Rejected.", metadata: {}, created_at: "2026-08-11T10:00:00Z" },
      { id: "approve-2", program_id: programId, student_profile_id: studentId, actor_profile_id: "director", event_type: "application_approved", summary: "Approved.", metadata: {}, created_at: "2026-08-21T10:00:00Z" },
    ],
  });

  assert.equal(events.filter((event) => event.event_type === "application_submitted").length, 2);
  assert.match(events.find((event) => event.id === "application-submitted:request-1").summary, /Anas submitted application #1 for Zach/);
  assert.equal(events.find((event) => event.id === "reject-1").context, "Application #1 of 2");
  assert.equal(events.find((event) => event.id === "approve-2").context, "Application #2 of 2");
});

test("uses the stored request id instead of timestamp inference for new audit entries", () => {
  const events = buildStudentTimeline({
    scope: "application", applications, people,
    events: [{ id: "exact", program_id: programId, student_profile_id: studentId, actor_profile_id: "director", event_type: "application_rejected", summary: "Rejected.", metadata: { enrollmentRequestId: "request-1" }, created_at: "2026-08-22T10:00:00Z" }],
  });
  assert.equal(events.find((event) => event.id === "exact").context, "Application #1 of 2");
});

test("application viewers receive application notes but no finance-only activity", () => {
  const events = buildStudentTimeline({
    scope: "application", applications, people,
    events: [
      { id: "application-note", program_id: programId, student_profile_id: studentId, actor_profile_id: "director", event_type: "manual_note", summary: "Application note", metadata: { enrollmentRequestId: "request-2" }, created_at: "2026-08-21T11:00:00Z" },
      { id: "finance-note", program_id: programId, student_profile_id: studentId, actor_profile_id: "director", event_type: "manual_note", summary: "Finance note", metadata: {}, created_at: "2026-08-21T12:00:00Z" },
      { id: "refund", program_id: programId, student_profile_id: studentId, actor_profile_id: "director", event_type: "payment_refunded", summary: "Refunded", metadata: {}, created_at: "2026-08-21T13:00:00Z" },
    ],
  });
  assert.ok(events.some((event) => event.id === "application-note"));
  assert.ok(!events.some((event) => event.id === "finance-note"));
  assert.ok(!events.some((event) => event.id === "refund"));
});

test("return invitations show their exact selected schedule and tuition without borrowing a later application's schedule", () => {
  const invitation = { id: "return", program_id: programId, student_profile_id: studentId, actor_profile_id: "director", event_type: "return_invited", summary: "Return invitation sent.", metadata: { enrollmentRequestId: "request-2", invitationTermsId: "terms-old", returnContext: { schedule: { trackNames: ["Saturday & Sunday"] }, balanceCents: 10000 } }, created_at: "2026-08-22T10:00:00Z" };
  const result = buildStudentTimeline({ scope: "application", applications: applications.map(a => ({ ...a, payment_terms_id: "new-terms", track_names: ["Wrong later schedule"] })), people, events: [invitation], returnTerms: [{ id: "terms-old", amount_cents: 10000, payment_type: "monthly", opening_tuition: { month: "2026-08", amountCents: 0 } }] });
  const event = result.find(e => e.id === "return");
  assert.deepEqual(event.details, [{ label: "Schedule", value: "Saturday & Sunday" }, { label: "Monthly tuition", value: "$100.00" }, { label: "Return month", value: "2026-08" }, { label: "Return-month tuition", value: "$0.00" }]);
  assert.doesNotMatch(JSON.stringify(event), /Wrong later schedule|balanceCents/);
});

test("legacy invitations use the selected schedule only while the application still points to that exact invitation", () => {
  const event = { id: "legacy", program_id: programId, student_profile_id: studentId, actor_profile_id: "director", event_type: "return_invited", summary: "Sent", metadata: { enrollmentRequestId: "request-2", invitationTermsId: "terms" }, created_at: "2026-08-22T10:00:00Z" };
  for (const same of [true, false]) {
    const result = buildStudentTimeline({ scope: "finance", people, events: [event], applications: applications.map(a => ({ ...a, payment_terms_id: same ? "terms" : "replacement", track_names: ["Both days"] })) });
    assert.equal(result.find(e => e.id === "legacy").details.some(d => d.value === "Both days"), same);
  }
});

test("schedule events describe the previous and new sections, price and billing date", () => {
  const result = buildStudentTimeline({ scope: "finance", applications: [], people, events: [{ id: "schedule", program_id: programId, student_profile_id: studentId, actor_profile_id: "director", event_type: "schedule_change_proposed", summary: "Schedule change reviewed.", created_at: "2026-12-20T10:00:00Z", metadata: { changeId: "change", effectiveAt: "2027-01-01T15:00:00Z", details: { fromNames: ["Sunday"], toNames: ["Saturday & Sunday"], amountCents: 10000, paymentType: "monthly", timeZone: "UTC", attendanceOnAcceptance: true } } }] });
  assert.equal(result[0].details.find(d => d.label === "From").value, "Sunday");
  assert.equal(result[0].details.find(d => d.label === "To").value, "Saturday & Sunday");
  assert.equal(result[0].details.find(d => d.label === "Monthly tuition").value, "$100.00");
  assert.match(result[0].details.find(d => d.label === "Billing starts").value, /2027/);
});
