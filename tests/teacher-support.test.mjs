import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import ts from "typescript";
import * as responsePolicy from "../src/lib/programs/schedule-response.ts";
import { isCurrentEnrollmentStatus } from "../src/lib/programs/enrollment-status.ts";
const compile = async (path) =>
  ts.transpileModule(await readFile(new URL(path, import.meta.url), "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
const clientExports = {};
const teacherExports = {};
vm.runInNewContext(await compile("../src/lib/support-view/teacher-client.ts"), {
  exports: teacherExports, Date, Intl,
  require: name => { if (name.endsWith("schedule-response")) return responsePolicy; throw Error(name); },
});
const { teacherSnapshot } = teacherExports;
vm.runInNewContext(await compile("../src/lib/support-view/portal-client.ts"), {
  exports: clientExports,
  structuredClone,
  require: (name) =>
    name.endsWith("teacher-client")
      ? { teacherSnapshot }
      : { isCurrentEnrollmentStatus },
});
const bundle = () => ({
  profile: { id: "teacher", account_type: "teacher" },
  publicDetails: {},
  tables: {
    mosques: [{ id: "mosque" }],
    programs: [
      {
        id: "class",
        title: "Class",
        director_profile_id: "director",
        schedule_timezone: "UTC",
      },
    ],
    program_teachers: [
      {
        program_id: "class",
        teacher_profile_id: "teacher",
        role: "instructor",
        can_manage_finances: true,
        can_view_applications: true,
        can_view_student_records: true,
      },
    ],
    profiles: [
      { id: "teacher" },
      { id: "child", full_name: "Child" },
      { id: "parent", full_name: "Parent" },
    ],
    enrollments: [
      {
        id: "e",
        program_id: "class",
        student_profile_id: "child",
        status: "active",
      },
    ],
    enrollment_requests: [
      {
        id: "request",
        program_id: "class",
        student_profile_id: "child",
        status: "pending",
      },
    ],
    program_payments: [
      {
        id: "pay",
        program_id: "class",
        student_profile_id: "child",
        amount_cents: 5000,
        currency: "cad",
        paid_at: "2026-12-01T12:00:00Z",
      },
    ],
    parent_child_links: [
      { child_profile_id: "child", parent_profile_id: "parent" },
    ],
  },
});
test("teacher preview uses assigned classes and production roster/application/finance contracts", async () => {
  const b = bundle(),
    c = clientExports.createSupportPortalClient(b, "demo");
  assert.equal(
    (await c.rpc("get_teacher_programs_snapshot", { p_slug: "demo" })).data
      .programs[0].id,
    "class",
  );
  assert.equal(
    (
      await c.rpc("get_teacher_roster_snapshot", { p_program_id: "class" })
    ).data.profiles.find((p) => p.id === "child").full_name,
    "Child",
  );
  assert.equal(
    (
      await c.rpc("get_program_applications_snapshot", {
        p_program_id: "class",
      })
    ).data.requests.length,
    1,
  );
  assert.equal(
    (await c.rpc("get_program_finances_snapshot", { p_program_id: "class" }))
      .data.hasAccess,
    true,
  );
  const transactions = (
    await c.rpc("get_program_finance_transactions", {
      p_program_id: "class",
      p_month: "2026-12-01",
    })
  ).data;
  assert.equal(transactions.total, 1);
  assert.equal(transactions.entries[0].parentName, "Parent");
  assert.equal(
    (
      await c.rpc("get_program_finance_transactions", {
        p_program_id: "class",
        p_month: "2026-11-01",
      })
    ).data.total,
    0,
  );
  assert.equal(
    (await c.rpc("get_program_finance_overview", { p_program_id: "class" }))
      .data.totalCollectedCents,
    5000,
  );
  for (const name of [
    "claim_program_instructor_code",
    "respond_schedule_change",
    "approve_enrollment_request",
    "unknown",
  ])
    assert.ok((await c.rpc(name, {})).error);
  assert.ok(
    (await c.from("enrollment_requests").update({ status: "approved" })).error,
  );
  assert.ok((await c.auth.setSession({})).error);
});
test("director status does not imply finance permission, and foreign class reads fail closed", async () => {
  const b = bundle();
  b.tables.programs[0].director_profile_id = "teacher";
  b.tables.program_teachers[0].can_manage_finances = false;
  const c = clientExports.createSupportPortalClient(b, "demo");
  assert.equal(
    (await c.rpc("get_program_finances_snapshot", { p_program_id: "class" }))
      .data.hasAccess,
    false,
  );
  assert.ok(
    (await c.rpc("get_program_finances_snapshot", { p_program_id: "foreign" }))
      .error,
  );
  assert.ok(
    (await c.rpc("get_teacher_programs_snapshot", { p_slug: "other" })).error,
  );
  b.tables.support_teacher_capabilities = [
    { program_id: "class", can_manage_finances: true },
  ];
  assert.equal(
    (
      await clientExports
        .createSupportPortalClient(b, "demo")
        .rpc("get_program_finances_snapshot", { p_program_id: "class" })
    ).data.hasAccess,
    true,
  );
});
test("server teacher bundle scopes classes, contacts and finance to the selected teacher without writes", async () => {
  const data = bundle().tables;
  data.profiles[0].account_type = "teacher";
  data.programs.push({
    id: "foreign",
    mosque_id: "other",
    director_profile_id: "teacher",
  });
  data.programs[0].mosque_id = "mosque";
  data.program_teachers.push({
    id: "unclaimed",
    program_id: "class",
    invite_code: "PRIVATECODE",
    teacher_profile_id: null,
  });
  data.profiles.push({
    id: "foreign-child",
    full_name: "Foreign",
    email: "private@example.test",
  });
  data.enrollments.push({
    program_id: "foreign",
    student_profile_id: "foreign-child",
  });
  data.mosques = [{ id: "mosque", slug: "demo" }];
  data.mosque_memberships = [
    {
      mosque_id: "mosque",
      profile_id: "teacher",
      role: "teacher",
      status: "active",
    },
  ];
  const code = await compile("../src/lib/support-view/teacher-data.ts"),
    exports = {};
  const db = {
    rpc: async () => ({ data: true, error: null }),
    from(name) {
      let values = [...(data[name] || [])],
        fields = "*";
      const q = {
        select(s) {
          fields = s;
          return q;
        },
        eq(k, v) {
          values = values.filter((r) => r[k] === v);
          return q;
        },
        in(k, v) {
          values = values.filter((r) => v.includes(r[k]));
          return q;
        },
        limit(n) {
          values = values.slice(0, n);
          return q;
        },
        then(resolve, reject) {
          return Promise.resolve({
            error: null,
            data:
              fields === "*"
                ? values
                : values.map((r) =>
                    Object.fromEntries(
                      fields.split(",").map((k) => [k, r[k] ?? null]),
                    ),
                  ),
          }).then(resolve, reject);
        },
        insert() {
          throw Error("write");
        },
        update() {
          throw Error("write");
        },
      };
      return q;
    },
  };
  vm.runInNewContext(code, {
    exports,
    Set,
    Array,
    Promise,
    Error,
    require: () => ({}),
  });
  const result = await exports.loadSupportTeacher(db, {
    mosque: { id: "mosque", slug: "demo" },
    profile: { id: "teacher", account_type: "teacher" },
  });
  assert.equal(result.tables.programs.length, 1);
  assert.equal(result.tables.program_payments.length, 1);
  assert.doesNotMatch(
    JSON.stringify(result),
    /PRIVATECODE|private@example|foreign-child/,
  );
  assert.equal(result.profile.id, "teacher");
});

test('teacher account view matches response follow-up and clears it after departure',()=>{
  const b=bundle();b.tables.programs[0].director_profile_id='teacher';
  b.tables.program_track_switch_requests=[{id:'switch',enrollment_id:'e',program_id:'class',student_profile_id:'child',status:'declined',requested_at:new Date().toISOString(),decided_at:new Date().toISOString(),change_details:{studentName:'Child',attendanceOnAcceptance:true}}];
  let snapshot=teacherSnapshot(b,'get_teacher_inbox_snapshot',{});
  assert.equal(snapshot.scheduleResponseItems.length,1);assert.equal(snapshot.scheduleResponseItems[0].needsAction,true);
  assert.match(snapshot.scheduleResponseItems[0].title,/won’t continue on both days/);
  assert.equal(teacherSnapshot(b,'get_notification_counts',{}).actionRequired,true);
  b.tables.enrollments[0].status='withdrawn';
  snapshot=teacherSnapshot(b,'get_teacher_inbox_snapshot',{});
  assert.equal(snapshot.scheduleResponseItems[0].needsAction,false);assert.match(snapshot.scheduleResponseItems[0].message,/resolved/);
  b.tables.programs[0].director_profile_id='someone-else';
  assert.equal(teacherSnapshot(b,'get_teacher_inbox_snapshot',{}).scheduleResponseItems.length,0);
});
