import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";
import { compile } from "./helpers/opening-tuition.mjs";
const code = compile(
  (await readFile(
    new URL("../src/app/api/stripe/webhook/route.ts", import.meta.url),
    "utf8",
  )) + "\nexport const testUpdateSubscription=updateSubscription;",
);
test("a late old subscription event cannot restore the previous price or agreement", async () => {
  const writes = [],
    reads = [];
  const current = {
    id: "sub",
    status: "active",
    metadata: { payment_terms_id: "new_terms" },
    customer: "customer",
    schedule: null,
    items: {
      data: [
        {
          price: { id: "new_price" },
          current_period_start: 1800000000,
          current_period_end: 1802600000,
        },
      ],
    },
    cancel_at_period_end: false,
  };
  const db = {
    from: (table) => {
      let write;
      const q = {
        update: (patch) => {
          write = { table, patch, filters: {} };
          writes.push(write);
          return q;
        },
        eq: (k, v) => {
          write.filters[k] = v;
          return q;
        },
        then: (resolve) => resolve({ error: null }),
      };
      return q;
    },
  };
  const exports = {};
  vm.runInNewContext(code, {
    exports,
    Date,
    Error,
    require: (n) => {
      if (n === "stripe") return { default: class {} };
      if (n.endsWith("/stripe/server"))
        return {
          getStripe: () => ({
            subscriptions: {
              retrieve: async (id) => {
                reads.push(id);
                return current;
              },
            },
          }),
          shouldUseStripeConnect: () => false,
        };
      if (n.endsWith("/supabase/service"))
        return { createSupabaseServiceClient: () => db };
      return {};
    },
  });
  await exports.testUpdateSubscription(
    {
      id: "sub",
      status: "active",
      metadata: { payment_terms_id: "old_terms" },
      items: { data: [{ price: { id: "old_price" } }] },
    },
    undefined,
  );
  assert.deepEqual(reads, ["sub"]);
  assert.equal(
    writes.find((w) => w.table === "program_subscriptions").patch
      .stripe_price_id,
    "new_price",
  );
  assert.equal(
    writes.find((w) => w.table === "program_payment_terms").filters.id,
    "new_terms",
  );
});
