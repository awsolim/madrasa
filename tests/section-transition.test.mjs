import test from "node:test";
import assert from "node:assert/strict";
import { sectionPolicy as policy } from "./helpers/section-transition.mjs";
test("admissions use the required section while historical section objects stay intact", () => {
  const tracks = [
    { id: "sat", is_active: true },
    { id: "sun", is_active: true },
    { id: "both", is_active: true },
    { id: "old", is_active: false },
  ];
  assert.deepEqual(
    Array.from(
      policy.admissionTracks({ required_program_track_id: "both" }, tracks),
    ).map((t) => t.id),
    ["both"],
  );
  assert.equal(tracks.length, 4);
  assert.equal(policy.admissionTracks({}, tracks).length, 3);
  assert.equal(
    policy.isSectionTransition(
      { required_program_track_id: "both" },
      ["sat"],
      ["both"],
    ),
    true,
  );
  assert.equal(
    policy.isSectionTransition(
      { required_program_track_id: "both" },
      ["both"],
      ["both"],
    ),
    false,
  );
});
test("a February transition preserves the existing first-of-month collection time across an unchanged January renewal", () => {
  const at = policy.transitionRenewal(
    "2027-02",
    "America/Resolute",
    "2027-01-01T15:00:00Z",
    Date.parse("2026-12-22"),
  );
  assert.equal(at, "2027-02-01T15:00:00.000Z");
  const dst = policy.transitionRenewal(
    "2027-04",
    "America/Edmonton",
    "2027-01-01T16:00:00Z",
    Date.parse("2026-12-22"),
  );
  assert.equal(dst, "2027-04-01T16:00:00.000Z");
});
test("elapsed months and non-calendar renewals cannot silently move a billing anchor", () => {
  assert.throws(
    () =>
      policy.transitionRenewal(
        "2026-12",
        "UTC",
        null,
        Date.parse("2026-12-22"),
      ),
    /future/,
  );
  assert.throws(
    () =>
      policy.transitionRenewal(
        "2027-02",
        "UTC",
        "2027-01-12T15:00:00Z",
        Date.parse("2026-12-22"),
      ),
    /review/,
  );
  assert.throws(
    () =>
      policy.transitionRenewal(
        "2027-01",
        "UTC",
        "2027-02-01T15:00:00Z",
        Date.parse("2026-12-22"),
      ),
    /review/,
  );
});

test('confirmation changes attendance now and quotes the next first-of-month price through the February deadline',()=>{
 const december=policy.immediateTransitionQuote('2027-02','UTC','2027-01-01T09:00:00Z',Date.parse('2026-12-23'));
 assert.equal(december.billingStartsAt,'2027-01-01T09:00:00.000Z');
 assert.equal(december.acceptBefore,'2027-02-01T00:00:00.000Z');
 const january=policy.immediateTransitionQuote('2027-02','UTC','2027-01-01T09:00:00Z',Date.parse('2027-01-12'));
 assert.equal(january.billingStartsAt,'2027-02-01T09:00:00.000Z');
 assert.equal(january.acceptBefore,december.acceptBefore);
 assert.throws(()=>policy.immediateTransitionQuote('2027-02','UTC',null,Date.parse('2027-02-01')),/deadline has passed/);
});
