import { sectionPolicy } from "./helpers/section-transition.mjs";
import { helpContact } from "./helpers/help-contact.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { compile } from "./helpers/opening-tuition.mjs";
const code = compile(
  await readFile(
    new URL("../src/app/api/schedule-changes/route.ts", import.meta.url),
    "utf8",
  ),
);
const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`,
  p = id(1),
  student = id(2),
  op = id(3),
  parent = id(4),
  teacher = id(5);
function fixture({
  allowed = true,
  finance = true,
  user = teacher,
  priceEditable = true,
  prior = false,
  transition = false,
  immediate = false,
} = {}) {
  const calls = [];
  let stored = prior
    ? {
        id: op,
        program_id: p,
        student_profile_id: student,
        requested_by: teacher,
        status: "awaiting_acceptance",
        recipient_profile_id: parent,
        change_details: {
          programTitle: "Class",
          studentName: "Child",
          fromNames: ["Both"],
          toNames: ["Saturday"],
          oldAmountCents: 10000,
          amountCents: 12000,
          ...(immediate ? {attendanceOnAcceptance:true,transitionDeadlineMonth:'2099-02',timeZone:'UTC',priceChanged:true,renewalAt:new Date(Date.UTC(new Date().getUTCFullYear(),new Date().getUTCMonth()+1,1,9)).toISOString()} : {}),
        },
        effective_at: new Date(Date.now() + 86400000).toISOString(),
      }
    : null;
  const snapshot = { enrollmentId: id(6) };
  const preview = {
    program: {
      id: p,
      is_paid: true,
      track_selection_mode: "exact",
      track_selection_count: 1,
      ...(transition ? {required_program_track_id:id(7),track_transition_month:"2099-02"} : {}),
    },
    enrollment: { id: id(6) },
    tracks: [{ id: id(7), is_active: true, name: "Saturday" }],
    currentTracks: [id(8)],
    student: { age: "10" },
    recipient: parent,
    details: {
      snapshot,
      programTitle: "Class",
      studentName: "Child",
      fromNames: ["Both"],
      oldAmountCents: 10000,
      paymentType: "monthly",
      renewalAt: transition ? new Date(Date.UTC(new Date().getUTCFullYear(),new Date().getUTCMonth()+1,1,9)).toISOString() : new Date(Date.now() + 86400000).toISOString(),
      timeZone: "UTC",
    },
    priceEditable,
  };
  const db = {
    auth: {
      getUser: async () => ({
        data: { user: user ? { id: user } : null },
        error: null,
      }),
    },
    from: (table) => ({
      select() {
        return this;
      },
      eq() {
        return this;
      },
      not() {
        return this;
      },
      in() {
        return this;
      },
      limit() {
        return this;
      },
      order() {
        return this;
      },
      async single() {
        return {
          data: table === "programs" ? { is_paid: true, mosque_id:'masjid' } : stored,
          error: null,
        };
      },
      async maybeSingle() {
        return {
          data: table === "program_track_switch_requests" ? stored : table === 'parent_child_links' ? {id:'verified-link'} : null,
          error: null,
        };
      },
    }),
  };
  const exports = {};
  vm.runInNewContext(code, {
    exports,
    Response,
    Date,
    Number,
    Math,
    Set,
    JSON,
    Error,
    require: (n) => {
      if(n.endsWith('/help/contact'))return helpContact;
      if (n.endsWith("/supabase/service"))
        return { createSupabaseServiceClient: () => db };
      if (n.endsWith("/programs/auth"))
        return {
          requireProgramEnrollmentAccess: async () => {
            calls.push(["authorize"]);
            return { ok: allowed, error: "Denied" };
          },
        };
      if (n.endsWith("/finance/auth"))
        return {
          requireProgramFinanceAccess: async () => ({
            ok: finance,
            error: "Finance denied",
          }),
        };
      if (n.endsWith("/schedule-changes"))
        return {
          scheduleChangePreview: async () => {
            calls.push(["preview"]);
            return preview;
          },
          scheduleRPC: async (_db, name, args) => {
            calls.push([name, args]);
            if(name==='immediate_transition_ready')return 1;
            if (name === "save_reviewed_schedule_change") {
              stored = {
                id: op,
                program_id: p,
                student_profile_id: student,
                requested_by: teacher,
                recipient_profile_id: parent,
                status: args.p_details.requiresAcceptance
                  ? "awaiting_acceptance"
                  : "processing",
                change_details: args.p_details,
                effective_at: args.p_effective,
              };
              return stored;
            }
            return stored;
          },
          processScheduleChange: async () => calls.push(["process"]),
          notifyScheduleChange: async () => calls.push(["notify"]),
        };
      if(n.endsWith("/section-transition")) return sectionPolicy;
      if (n.endsWith("/schedule-change-policy"))
        return {
          liveScheduleChangeStates: ["awaiting_acceptance"],
          validateScheduleSelection: () => {},
          scheduleChangeTiming: (v) => v,
        };
      if (n.endsWith("/monitoring/log-error"))
        return { logServerError: async () => {} };
      throw Error(n);
    },
  });
  const run = (body = {}) =>
    exports.POST(
      new Request("https://app/api/schedule-changes", {
        method: "POST",
        headers: { authorization: "Bearer synthetic" },
        body: JSON.stringify({
          action: "create",
          id: op,
          programId: p,
          studentId: student,
          confirmed: true,
          trackIds: [id(7)],
          snapshot,
          amountCents: 12000,
          effectiveAt: "now",
          ...body,
        }),
      }),
    );
  return { calls, run };
}
test("teacher and finance permissions are both checked before reading schedule or payment details", async () => {
  for (const opts of [{ allowed: false }, { finance: false }, { user: null }]) {
    const h = fixture(opts);
    assert.notEqual((await h.run()).status, 200);
    assert.equal(
      h.calls.some((c) => c[0] === "preview"),
      false,
    );
    assert.equal(
      h.calls.some((c) => c[0] === "process"),
      false,
    );
  }
});
test('a family must review the current next-month billing quote before immediate attendance can be accepted',async()=>{
 const stale=fixture({prior:true,immediate:true,user:parent});
 assert.equal((await stale.run({action:'accept',billingStartsAt:'2099-01-01T09:00:00Z'})).status,409);
 assert.equal(stale.calls.some(c=>c[0]==='accept_immediate_transition'),false);
 const h=fixture({prior:true,immediate:true,user:parent}),quoted=new Date(Date.UTC(new Date().getUTCFullYear(),new Date().getUTCMonth()+1,1,9)).toISOString();
 assert.equal((await h.run({action:'accept',billingStartsAt:quoted})).status,200);
 assert.equal(h.calls.find(c=>c[0]==='accept_immediate_transition')[1].p_billing_at,quoted);
 assert.equal(h.calls.some(c=>c[0]==='respond_schedule_change'),false);
});
test("a price increase creates a family proposal and never schedules Stripe before acceptance", async () => {
  const h = fixture();
  assert.equal((await h.run()).status, 200);
  const args = h.calls.find((c) => c[0] === "save_reviewed_schedule_change")[1];
  assert.equal(args.p_details.requiresAcceptance, true);
  assert.equal(args.p_recipient, parent);
  assert.equal(args.p_details.priceChanged, true);
  assert.notEqual(args.p_effective, "now");
  assert.equal(
    h.calls.some((c) => c[0] === "process"),
    false,
  );
});
test("a reduction uses renewal without changing the current month or creating checkout", async () => {
  const h = fixture();
  assert.equal((await h.run({ amountCents: 6000 })).status, 200);
  const args = h.calls.find((c) => c[0] === "save_reviewed_schedule_change")[1];
  assert.equal(args.p_details.requiresAcceptance, false);
  assert.equal(
    h.calls.some((c) => c[0] === "process"),
    true,
  );
});
test("stale enrollment previews and unsupported payment-plan changes are blocked before saving", async () => {
  for (const [h, body] of [
    [fixture(), { snapshot: { changed: true } }],
    [fixture({ priceEditable: false }), {}],
  ]) {
    assert.notEqual((await h.run(body)).status, 200);
    assert.equal(
      h.calls.some((c) => c[0] === "save_reviewed_schedule_change"),
      false,
    );
  }
});
test("a repeated operation reuses the immutable proposal rather than replacing its terms", async () => {
  const h = fixture({ prior: true });
  assert.equal((await h.run({ amountCents: 30000 })).status, 200);
  assert.equal(
    h.calls.some((c) => c[0] === "save_reviewed_schedule_change"),
    false,
  );
  assert.equal(
    h.calls.some((c) => c[0] === "preview"),
    false,
  );
});
test("an unrelated account cannot accept someone else proposal", async () => {
  const h = fixture({ prior: true, user: id(99) });
  assert.notEqual((await h.run({ action: "accept" })).status, 200);
  assert.equal(
    h.calls.some((c) => c[0] === "respond_schedule_change"),
    false,
  );
});

test('a required schedule transition requires acceptance even when tuition stays unchanged or decreases',async()=>{
 for(const amount of [10000,6000]) {const h=fixture({transition:true});assert.equal((await h.run({amountCents:amount})).status,200);const args=h.calls.find(c=>c[0]==='save_reviewed_schedule_change')[1];assert.equal(args.p_details.requiresAcceptance,true);assert.equal(args.p_details.transitionDeadlineMonth,'2099-02');assert.equal(h.calls.some(c=>c[0]==='process'),false);assert.equal(args.p_details.attendanceOnAcceptance,true);assert.equal(args.p_details.acceptBefore,'2099-02-01T00:00:00.000Z');}
});
