import test from "node:test";
import assert from "node:assert/strict";
import { isChildStudent } from "../src/lib/student-classification.ts";
test("legacy child profiles use their parent relationship; adult accounts remain adult", () => {
  assert.equal(
    isChildStudent({ account_type: "student" }, { id: "parent" }),
    true,
  );
  assert.equal(isChildStudent({ account_type: "child" }), true);
  assert.equal(isChildStudent({ account_type: "student" }, null), false);
  assert.equal(isChildStudent(null), false);
});
