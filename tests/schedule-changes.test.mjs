import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { compile } from "./helpers/opening-tuition.mjs";
const policy = {};
vm.runInNewContext(
  compile(
    await readFile(
      new URL("../src/lib/programs/schedule-change-policy.ts", import.meta.url),
      "utf8",
    ),
  ),
  { exports: policy, Date, Set, Error, Number, Math },
);
const program = {
  track_selection_mode: "exact",
  track_selection_count: 1,
  age_range_text: "3-15",
  audience_gender: "all",
};
const tracks = [
  { id: "a", name: "Saturday", is_active: true, age_min: null, age_max: null },
  { id: "b", name: "Sunday", is_active: true, age_min: null, age_max: null },
];
test("selection checks the class rule, active sections and student eligibility", () => {
  assert.doesNotThrow(() =>
    policy.validateScheduleSelection(program, tracks, ["a"], { age: "10" }),
  );
  assert.doesNotThrow(() =>
    policy.validateScheduleSelection(
      { ...program, audience_gender: "Brothers & Sisters" },
      tracks,
      ["a"],
      { age: "10", gender: "male" },
    ),
  );
  assert.throws(
    () =>
      policy.validateScheduleSelection(program, tracks, ["a", "b"], {
        age: "10",
      }),
    /rules/,
  );
  assert.throws(
    () =>
      policy.validateScheduleSelection(program, tracks, ["a", "a"], {
        age: "10",
      }),
    /available/,
  );
  assert.throws(
    () =>
      policy.validateScheduleSelection(program, tracks, ["missing"], {
        age: "10",
      }),
    /available/,
  );
  assert.throws(
    () =>
      policy.validateScheduleSelection(program, tracks, ["a"], { age: "20" }),
    /age/,
  );
  assert.throws(
    () =>
      policy.validateScheduleSelection(
        program,
        [{ ...tracks[0], gender_override: "sisters" }],
        ["a"],
        { age: "10", gender: "male" },
      ),
    /audience/,
  );
});
test("expired proposals cannot be accepted or silently backdated", () => {
  assert.throws(
    () =>
      policy.scheduleChangeTiming(
        "2026-01-01",
        false,
        Date.parse("2026-02-01"),
      ),
    /passed/,
  );
  assert.throws(
    () =>
      policy.scheduleChangeTiming(
        "2026-02-01T00:01:00Z",
        true,
        Date.parse("2026-02-01T00:00:00Z"),
      ),
    /time/,
  );
});

const code = compile(
  await readFile(
    new URL("../src/lib/programs/schedule-changes.ts", import.meta.url),
    "utf8",
  ),
);
function harness({
  nowDue = false,
  increase = false,
  existingFixed = false,
  cancel = false,
  failConfigureOnce = false,
} = {}) {
  const id = "change",
    at = Math.floor(Date.now() / 1000) + (nowDue ? -10 : 86400),
    calls = [];
  const phase = {
    start_date: at - 86400,
    end_date: at + (existingFixed ? 864000 : 0),
    items: [{ price: "old_price", quantity: 1 }],
    discounts: [],
    default_tax_rates: [],
    add_invoice_items: [],
    metadata: { payment_terms_id: "old_terms" },
  };
  const schedule = {
    id: "schedule",
    status: "active",
    end_behavior: existingFixed ? "cancel" : "release",
    phases: [phase],
  };
  const sub = {
    id: "sub",
    status: "active",
    items: {
      data: [
        {
          price: {
            id: nowDue ? "new_price" : "old_price",
            product: "product",
            recurring: { interval: "month", interval_count: 1 },
          },
          quantity: 1,
        },
      ],
    },
    metadata: nowDue
      ? { payment_terms_id: id, schedule_change_id: id }
      : { payment_terms_id: "old_terms" },
    schedule: existingFixed ? "schedule" : null,
  };
  const details = {
    snapshot: { subscriptionId: "sub", priceId: "old_price" },
    programTitle: "Class",
    studentName: "Child",
    timeZone: "UTC",
    fromNames: ["Both days"],
    toNames: ["Saturday"],
    oldAmountCents: 10000,
    amountCents: increase ? 12000 : 6000,
    paymentType: "monthly",
    priceChanged: true,
    requiresAcceptance: increase,
    stripeAccountId: null,
    originalScheduleId: existingFixed ? "schedule" : null,
    ...(nowDue
      ? { configured: true, newPriceId: "new_price", scheduleId: "schedule" }
      : {}),
    ...(cancel
      ? {
          configured: true,
          newPriceId: "new_price",
          scheduleId: "schedule",
          ...(existingFixed ? { originalSchedule: schedule } : {}),
        }
      : {}),
  };
  const row = {
    id,
    status: cancel ? "cancelling" : nowDue ? "scheduled" : "processing",
    change_details: details,
    effective_at: new Date(at * 1000).toISOString(),
    program_id: "class",
    student_profile_id: "child",
  };
  let fail = failConfigureOnce;
  const stripe = {
    subscriptions: { retrieve: async () => sub },
    prices: {
      create: async (args, opts) => {
        calls.push(["price", args, opts]);
        return { id: "new_price" };
      },
    },
    subscriptionSchedules: {
      retrieve: async () => schedule,
      create: async (args, opts) => {
        calls.push(["attach", args, opts]);
        sub.schedule = "schedule";
        return schedule;
      },
      update: async (id, args, opts) => {
        calls.push(["configure", id, args, opts]);
        if (fail) {
          fail = false;
          throw Error("Temporary network failure");
        }
        return schedule;
      },
      release: async (...args) => calls.push(["release", ...args]),
    },
  };
  const db = {
    rpc: async (name, args) => {
      calls.push([name, args]);
      return {
        data: name === "claim_schedule_change" ? structuredClone(row) : true,
        error: null,
      };
    },
    from: () => ({
      update: (patch) => ({
        eq: async () => {
          Object.assign(row, patch);
          return { error: null };
        },
      }),
    }),
  };
  const exports = {};
  vm.runInNewContext(code, {
    exports,
    Date,
    Set,
    JSON,
    Number,
    Math,
    Error,
    require: (n) => {
      if (n === "server-only") return {};
      if (n.endsWith("/stripe/server"))
        return { getStripe: () => stripe, shouldUseStripeConnect: () => false };
      if (n.endsWith("/schedule-change-policy")) return policy;
      if (
        n.endsWith("/email/notifications") ||
        n.endsWith("/email/resend") ||
        n.endsWith("/push/send-push")
      )
        return {};
      throw Error(n);
    },
  });
  return {
    row,
    calls,
    exports,
    run: () => exports.processScheduleChange(db, id),
  };
}
test("a recurring reduction keeps the same subscription, creates no immediate invoice and uses no prorations", async () => {
  const h = harness();
  await h.run();
  assert.equal(h.row.status, "scheduled");
  const args = h.calls.find((c) => c[0] === "configure")[2];
  assert.equal(args.proration_behavior, "none");
  assert.ok(args.phases.every((p) => p.proration_behavior === "none"));
  assert.equal(args.phases[0].items[0].price, "old_price");
  assert.equal(args.phases[1].items[0].price, "new_price");
  assert.equal(args.phases[1].metadata.payment_terms_id, "change");
  assert.equal(
    h.calls.some((c) => c[0] === "apply_schedule_change"),
    false,
  );
});
test("fixed plans retain the original end date and cancellation behavior", async () => {
  const h = harness({ existingFixed: true });
  await h.run();
  const args = h.calls.find((c) => c[0] === "configure")[2];
  assert.equal(args.end_behavior, "cancel");
  assert.equal(
    args.phases[1].end_date,
    h.row.change_details.originalSchedule.phases[0].end_date,
  );
  assert.equal(
    h.calls.some((c) => c[0] === "attach"),
    false,
  );
});
test("a confirmed Stripe transition applies the existing enrollment using the verified new price", async () => {
  const h = harness({ nowDue: true });
  await h.run();
  assert.equal(
    h.calls.find((c) => c[0] === "apply_schedule_change")[1].p_verified_price,
    "new_price",
  );
  assert.equal(
    h.calls.some((c) => c[0] === "price"),
    false,
  );
});
test("network retries reuse the same provider operation keys and preserve a resumable record", async () => {
  const h = harness({ failConfigureOnce: true });
  await assert.rejects(h.run(), /network/);
  assert.equal(h.row.status, "processing");
  await h.run();
  const configs = h.calls.filter((c) => c[0] === "configure");
  assert.equal(configs[0][3].idempotencyKey, configs[1][3].idempotencyKey);
  assert.equal(h.row.status, "scheduled");
});
test("cancelling an app-created future schedule releases it without ending the subscription", async () => {
  const h = harness({ cancel: true });
  await h.run();
  assert.equal(h.row.status, "cancelled");
  assert.equal(h.calls.filter((c) => c[0] === "release").length, 1);
  assert.equal(
    h.calls.some((c) => c[0] === "apply_schedule_change"),
    false,
  );
});
test("cancelling a change on a fixed plan restores its original phase instead of releasing its end date", async () => {
  const h = harness({ cancel: true, existingFixed: true });
  await h.run();
  const args = h.calls.find((c) => c[0] === "configure")[2];
  assert.equal(args.end_behavior, "cancel");
  assert.equal(args.phases[0].items[0].price, "old_price");
  assert.equal(
    h.calls.some((c) => c[0] === "release"),
    false,
  );
});
test("multi-phase or discounted plans are rejected rather than flattened", () => {
  const h = harness(),
    phase = {
      start_date: 1,
      end_date: Date.now() / 1000 + 999999,
      items: [{ price: "old", quantity: 1 }],
      discounts: [],
      default_tax_rates: [],
      add_invoice_items: [],
    };
  const sub = {
    metadata: {},
    items: {
      data: [
        { price: { recurring: { interval: "month", interval_count: 1 } } },
      ],
    },
  };
  assert.throws(
    () =>
      h.exports.reviewedSchedulePhases(
        { phases: [phase, phase], end_behavior: "cancel" },
        sub,
        Date.now() / 1000 + 86400,
        "new",
        "id",
      ),
    /multi-phase/,
  );
  assert.throws(
    () =>
      h.exports.reviewedSchedulePhases(
        { phases: [{ ...phase, discounts: [{}] }], end_behavior: "cancel" },
        sub,
        Date.now() / 1000 + 86400,
        "new",
        "id",
      ),
    /additional/,
  );
});
