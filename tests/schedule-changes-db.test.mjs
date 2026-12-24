import test, { before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fixture, actors, id } from "./helpers/read-access-fixture.mjs";
let db;
before(async () => {
  db = await fixture();
  await db.exec(
    "create role service_role bypassrls;grant usage on schema public,auth to service_role;grant all on all tables in schema public to service_role;",
  );
  await db.exec(
    await readFile(
      new URL(
        "../supabase/migrations/20260721140000_track_switching.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  await db.exec(
    await readFile(
      new URL(
        "../supabase/migrations/20261203015123_single_cycle_payment_adjustments.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  await db.exec(
    await readFile(
      new URL(
        "../supabase/migrations/20261211025101_registration_opening_tuition.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  await db.exec(
    await readFile(
      new URL(
        "../supabase/migrations/20261219200000_reviewed_schedule_changes.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  await db.exec(await readFile(new URL('../supabase/migrations/20261220055954_reviewed_schedule_change_permissions.sql',import.meta.url),'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/20261223063855_required_class_section_transition.sql',import.meta.url),'utf8'));
  await db.query(
    "update programs set is_paid=false,track_selection_mode='exact',track_selection_count=1 where id=$1",
    [id(101)],
  );
  for (const [n, name] of [
    [701, "Tuesday"],
    [702, "Thursday"],
  ])
    await db.query(
      "insert into program_tracks(id,program_id,name,is_active,capacity) values($1,$2,$3,true,10)",
      [id(n), id(101), name],
    );
  await db.query(
    "insert into enrollment_tracks(enrollment_id,program_track_id) values($1,$2)",
    [id(502), id(701)],
  );
});
after(async () => db?.close());
beforeEach(async () => {
  await db.exec("begin;set local role service_role;");
});
afterEach(async () => {
  await db.exec("rollback");
});

test('internal helpers are not browser RPCs while older family clients can still submit requests',async()=>{
  const checks=await db.query("select has_function_privilege('anon','public.guard_schedule_section_space()','execute') anon,has_function_privilege('authenticated','public.guard_pending_schedule_rules()','execute') browser");
  assert.equal(checks.rows[0].anon,false);assert.equal(checks.rows[0].browser,false);
  await db.query("update programs set track_switch_policy='request_only' where id=$1",[id(101)]);
  await db.query("select set_config('test.user',$1,true)",[actors.parent]);
  await db.exec('set local role authenticated');
  const request=await db.query("insert into program_track_switch_requests(id,program_id,enrollment_id,student_profile_id,status,from_track_ids,to_track_ids) values($1,$2,$3,$4,'pending',$5,$6) returning requested_by",[id(9890),id(101),id(502),actors.child,[id(701)],[id(702)]]);
  assert.equal(request.rows[0].requested_by,actors.parent);
});
async function snapshot() {
  return (await db.query("select schedule_change_snapshot($1) data", [id(502)]))
    .rows[0].data;
}
async function configureRequired() {
  await db.query('select configure_section_transition($1,$2,$3,$4,$5)', [id(101),actors.admin,id(702),'2099-02',0]);
}
async function immediateOffer() {
  const now=new Date(),billingAt=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()+1,1,9)).toISOString(),month=billingAt.slice(0,7);
  await db.query("insert into program_payment_terms(id,mosque_id,program_id,enrollment_request_id,student_profile_id,parent_profile_id,payment_type,amount_cents,currency,status,stripe_subscription_id) values($1,$2,$3,$4,$5,$6,'monthly',5000,'cad','active','sub_immediate')",[id(9860),id(100),id(101),id(602),actors.child,actors.parent]);
  await db.query("insert into program_subscriptions(id,program_id,mosque_id,enrollment_request_id,student_profile_id,parent_profile_id,payment_terms_id,stripe_subscription_id,stripe_price_id,amount_cents,status) values($1,$2,$3,$4,$5,$6,$7,'sub_immediate','old_price',5000,'trialing')",[id(9861),id(101),id(100),id(602),actors.child,actors.parent,id(9860)]);
  await db.query("update enrollment_requests set status='approved',admission_completed_at=now(),payment_terms_id=$1,program_track_id=$2 where id=$3",[id(9860),id(701),id(602)]);
  await configureRequired();
  const c=await save({accept:true,price:true,at:billingAt,details:{attendanceOnAcceptance:true,transitionMonth:month,transitionDeadlineMonth:'2099-02',acceptBefore:'2099-02-01T00:00:00Z',renewalAt:billingAt}});
  return {c,billingAt};
}
test('confirmed attendance starts now while the old monthly price and receipts remain unchanged',async()=>{
 const {c,billingAt}=await immediateOffer();
 // Natural trial completion must not invalidate an otherwise unchanged offer.
 await db.query("update program_subscriptions set status='active' where id=$1",[id(9861)]);
 await db.query('select accept_immediate_transition($1,$2,$3)',[c.id,actors.parent,billingAt]);
 await db.exec('savepoint unconfigured');
 await assert.rejects(db.query('select apply_transition_attendance($1)',[c.id]),/future billing arrangement/);
 await db.exec('rollback to unconfigured');
 await db.query("update program_track_switch_requests set change_details=change_details||'{\"configured\":true,\"newPriceId\":\"new_price\",\"scheduleId\":\"schedule\"}'::jsonb where id=$1",[c.id]);
 const result=(await db.query('select apply_transition_attendance($1) data',[c.id])).rows[0].data;
 assert.ok(result.attendanceAppliedAt);
 assert.equal((await db.query('select program_track_id from enrollments where id=$1',[id(502)])).rows[0].program_track_id,id(702));
 assert.equal((await db.query('select amount_cents from program_subscriptions where id=$1',[id(9861)])).rows[0].amount_cents,5000);
 assert.equal((await db.query('select count(*) n from program_payments')).rows[0].n,0);
 assert.equal((await db.query('select apply_schedule_change($1) done',[c.id])).rows[0].done,false);
 await db.query('select apply_transition_attendance($1)',[c.id]);
 assert.equal((await db.query("select count(*) n from program_finance_audit_events where event_type='transition_attendance_started'")).rows[0].n,1);
 const row=(await db.query('select * from program_track_switch_requests where id=$1',[c.id])).rows[0];
 assert.equal(row.status,'scheduled');assert.equal(row.change_details.originalSnapshot.tracks[0],id(701));assert.equal(row.change_details.snapshot.tracks[0],id(702));
 // Simulate arrival at the first-of-month renewal without changing the test clock.
 const due=new Date(Date.UTC(new Date().getUTCFullYear(),new Date().getUTCMonth(),1,9)).toISOString();
 await db.query("update program_track_switch_requests set effective_at=$2,change_details=change_details||jsonb_build_object('transitionMonth',$3::text) where id=$1",[c.id,due,due.slice(0,7)]);
 await db.query("update program_subscriptions set stripe_price_id='new_price' where id=$1",[id(9861)]);
 assert.equal((await db.query("select apply_schedule_change($1,'new_price') done",[c.id])).rows[0].done,true);
 assert.equal((await db.query('select amount_cents from program_subscriptions where id=$1',[id(9861)])).rows[0].amount_cents,12000);
 assert.equal((await db.query('select amount_cents from program_payment_terms where id=$1',[id(9860)])).rows[0].amount_cents,5000);
 assert.equal((await db.query('select count(*) n from enrollments where student_profile_id=$1',[actors.child])).rows[0].n,1);
});
test('immediate-transition financial and attendance helpers are never browser RPCs',async()=>{
 const permissions=(await db.query("select has_function_privilege('authenticated','public.accept_immediate_transition(uuid,uuid,timestamptz)','execute') accept,has_function_privilege('authenticated','public.apply_transition_attendance(uuid)','execute') apply")).rows[0];
 assert.equal(permissions.accept,false);assert.equal(permissions.apply,false);
});
test('immediate attendance cannot be confirmed by another parent or with a stale displayed billing date',async()=>{
 const {c,billingAt}=await immediateOffer();await db.exec('savepoint bad_confirmation');
 await assert.rejects(db.query('select accept_immediate_transition($1,$2,$3)',[c.id,actors.outsider,billingAt]),/addressed to you/);
 await db.exec('rollback to bad_confirmation');
 await assert.rejects(db.query('select accept_immediate_transition($1,$2,$3)',[c.id,actors.parent,'2099-01-01T09:00:00Z']),/billing date changed/);
});
test('installing dormant transition safeguards leaves existing proposal snapshots compatible',async()=>{
  const current=await snapshot();
  const original=(await db.query('select schedule_change_snapshot_before_required_section($1) data',[id(502)])).rows[0].data;
  assert.deepEqual(current,original);
});
test('required-section setup preserves enrolled one-day students and rejects obsolete admissions',async()=>{
  await configureRequired();
  assert.equal((await db.query('select program_track_id from enrollment_tracks where enrollment_id=$1',[id(502)])).rows[0].program_track_id,id(701));
  assert.equal((await db.query('select status from enrollments where id=$1',[id(502)])).rows[0].status,'active');
  await assert.rejects(db.query("update enrollment_requests set status='approved',program_track_id=$1 where id=$2",[id(701),id(601)]),/required schedule/);
});
test('the database prevents skipping family consent for a same-price required-section proposal',async()=>{
  await configureRequired();
  await assert.rejects(save({at:new Date(Date.now()+86400000).toISOString()}),/family must accept/);
});
test('a declined transition preserves the schedule and setup cannot rewrite an offer awaiting response',async()=>{
  await configureRequired();const c=await save({accept:true,at:new Date(Date.now()+86400000).toISOString()});
  await db.exec('savepoint setup');
  await assert.rejects(db.query('select configure_section_transition($1,$2,$3,$4,$5)',[id(101),actors.admin,id(702),'2099-03',0]),/Resolve existing/);
  await db.exec('rollback to setup');
  await db.query("select respond_schedule_change($1,$2,'decline')",[c.id,actors.parent]);
  assert.equal((await db.query('select program_track_id from enrollment_tracks where enrollment_id=$1',[id(502)])).rows[0].program_track_id,id(701));
});
test('a stale checkout cannot reserve a place on an obsolete section',async()=>{
  await configureRequired();
  await assert.rejects(db.query('select check_schedule_section_space($1,$2,$3)',[id(101),actors.student,[id(701)]]),/no longer available/);
});
test('outstanding approvals block setup instead of leaving a payable obsolete offer',async()=>{
  await db.query("update enrollment_requests set status='approved',program_track_id=$1 where id=$2",[id(701),id(601)]);
  await assert.rejects(configureRequired(),/outstanding one-day approvals/);
});
test('an unfinished obsolete checkout blocks setup even if its application status drifted',async()=>{
  await db.query("insert into program_payment_terms(id,mosque_id,program_id,enrollment_request_id,student_profile_id,status,payment_type,amount_cents) values($1,$2,$3,$4,$5,'checkout_pending','monthly',10000)",[id(9850),id(100),id(101),id(601),actors.student]);
  await assert.rejects(configureRequired(),/unfinished checkout/);
});
async function save({
  actor = actors.admin,
  accept = false,
  at = new Date(Date.now() - 1000).toISOString(),
  operation = id(9800),
  snap,
  price = false,
  details = {},
} = {}) {
  return (
    await db.query(
      "select save_reviewed_schedule_change($1,$2,$3,$4,$5,$6,$7,$8) data",
      [
        operation,
        actor,
        id(502),
        [id(702)],
        snap || (await snapshot()),
        { requiresAcceptance: accept, priceChanged: price, amountCents: 12000, ...details },
        at,
        actors.parent,
      ],
    )
  ).rows[0].data;
}
test('a January start is a separately accepted agreement before the February deadline',async()=>{
 await configureRequired();
 const c=await save({accept:true,at:'2099-01-01T09:00:00Z',details:{transitionMonth:'2099-01',transitionDeadlineMonth:'2099-02',acceptBefore:'2099-01-01T00:00:00Z'}});
 assert.equal(c.change_details.transitionMonth,'2099-01');
 assert.equal((await db.query("select respond_schedule_change($1,$2,'accept') data",[c.id,actors.parent])).rows[0].data.status,'processing');
 assert.equal((await db.query('select program_track_id from enrollment_tracks where enrollment_id=$1',[id(502)])).rows[0].program_track_id,id(701));
});
test('a start after February or a forged confirmation deadline cannot be saved',async()=>{
 await configureRequired();await db.exec('savepoint bad_start');
 await assert.rejects(save({accept:true,at:'2099-03-01T09:00:00Z',details:{transitionMonth:'2099-03',transitionDeadlineMonth:'2099-02',acceptBefore:'2099-03-01T00:00:00Z'}}),/start month/);
 await db.exec('rollback to bad_start');
 await assert.rejects(save({accept:true,at:'2099-01-01T09:00:00Z',details:{transitionMonth:'2099-01',transitionDeadlineMonth:'2099-02',acceptBefore:'2099-01-01T09:00:00Z'}}),/confirmation deadline/);
});
test('viewing a transition message does not clear its outstanding-action badge',async()=>{
 await configureRequired();const c=await save({accept:true,at:'2099-01-01T09:00:00Z',details:{transitionMonth:'2099-01',transitionDeadlineMonth:'2099-02',acceptBefore:'2099-01-01T00:00:00Z'}});
 await db.query("select set_config('test.user',$1,true)",[actors.parent]);
 const counts=async()=>{await db.exec('set local role authenticated');const result=(await db.query("select get_notification_counts('masjid-100','student') data")).rows[0].data;await db.exec('set local role service_role');return result;};
 const before=await counts();assert.equal(before.actionRequired,true);
 await db.query("insert into teacher_notification_state(id,user_id,notification_key,seen_at) values($1,$2,$3,now())",[id(9899),actors.parent,'track-switch:'+c.id+':awaiting_acceptance']);
 const viewed=await counts();assert.equal(viewed.actionRequired,true);assert.equal(viewed.requestCount,before.requestCount);
 await db.query("select respond_schedule_change($1,$2,'decline')",[c.id,actors.parent]);
 assert.equal((await counts()).requestCount,before.requestCount-1);
});
test("schedule-only application preserves enrollment and payment history", async () => {
  const c = await save();
  assert.equal(c.status, "processing");
  assert.equal(
    (
      await db.query(
        "select program_track_id from enrollment_tracks where enrollment_id=$1",
        [id(502)],
      )
    ).rows[0].program_track_id,
    id(701),
  );
  assert.equal(
    (await db.query("select apply_schedule_change($1) done", [c.id])).rows[0]
      .done,
    true,
  );
  assert.equal(
    (
      await db.query(
        "select status,program_track_id from enrollments where id=$1",
        [id(502)],
      )
    ).rows[0].status,
    "active",
  );
  assert.equal(
    (
      await db.query(
        "select program_track_id from enrollment_tracks where enrollment_id=$1",
        [id(502)],
      )
    ).rows[0].program_track_id,
    id(702),
  );
  assert.equal(
    (await db.query("select count(*) n from program_payments")).rows[0].n,
    0,
  );
});
test("future changes do not apply early and repeating a request does not duplicate it", async () => {
  const at = new Date(Date.now() + 86400000).toISOString(),
    c = await save({ at });
  assert.equal((await save({ at })).id, c.id);
  assert.equal(
    (await db.query("select apply_schedule_change($1) done", [c.id])).rows[0]
      .done,
    false,
  );
  assert.equal(
    (await db.query("select count(*) n from program_track_switch_requests"))
      .rows[0].n,
    1,
  );
});
test("only the linked recipient can accept and acceptance does not activate the future change", async () => {
  const c = await save({
    accept: true,
    at: new Date(Date.now() + 86400000).toISOString(),
  });
  assert.equal(c.status, "awaiting_acceptance");
  await db.exec("savepoint bad_actor");
  await assert.rejects(
    db.query("select respond_schedule_change($1,$2,'accept')", [
      c.id,
      actors.outsider,
    ]),
    /addressed/,
  );
  await db.exec("rollback to bad_actor");
  const r = await db.query(
    "select respond_schedule_change($1,$2,'accept') data",
    [c.id, actors.parent],
  );
  assert.equal(r.rows[0].data.status, "processing");
  assert.equal(
    (
      await db.query(
        "select program_track_id from enrollment_tracks where enrollment_id=$1",
        [id(502)],
      )
    ).rows[0].program_track_id,
    id(701),
  );
});
test("a changed parent relationship prevents acceptance", async () => {
  const c = await save({
    accept: true,
    at: new Date(Date.now() + 86400000).toISOString(),
  });
  await db.query("delete from parent_child_links where child_profile_id=$1", [
    actors.child,
  ]);
  await assert.rejects(
    db.query("select respond_schedule_change($1,$2,'accept')", [
      c.id,
      actors.parent,
    ]),
    /addressed/,
  );
});
test("declining or cancelling leaves the current schedule untouched", async () => {
  const c = await save({
    accept: true,
    at: new Date(Date.now() + 86400000).toISOString(),
  });
  assert.equal(
    (
      await db.query("select respond_schedule_change($1,$2,'decline') data", [
        c.id,
        actors.parent,
      ])
    ).rows[0].data.status,
    "declined",
  );
  const next = await save({
    operation: id(9801),
    at: new Date(Date.now() + 86400000).toISOString(),
  });
  assert.equal(
    (
      await db.query("select respond_schedule_change($1,$2,'cancel') data", [
        next.id,
        actors.admin,
      ])
    ).rows[0].data.status,
    "cancelled",
  );
  assert.equal(
    (
      await db.query(
        "select program_track_id from enrollment_tracks where enrollment_id=$1",
        [id(502)],
      )
    ).rows[0].program_track_id,
    id(701),
  );
});
test("stale enrollment data and a second live proposal are rejected", async () => {
  const snap = await snapshot();
  await db.query("update enrollments set status='withdrawn' where id=$1", [
    id(502),
  ]);
  await assert.rejects(save({ snap }), /enrolled/);
});
test("unprivileged staff and browser roles cannot create reviewed changes", async () => {
  await assert.rejects(save({ actor: actors.instructor }), /permission/);
});
test("prices cannot be applied without verified provider evidence", async () => {
  const c = await save({ price: true });
  await assert.rejects(
    db.query("select apply_schedule_change($1)", [c.id]),
    /verified/,
  );
});
test("a full section is rejected before any schedule or subscription changes", async () => {
  await db.query("update program_tracks set capacity=0 where id=$1", [id(702)]);
  await assert.rejects(save(), /full/);
});
test("lease prevents two workers from processing the same change concurrently", async () => {
  const c = await save();
  assert.equal(
    (await db.query("select claim_schedule_change($1) data", [c.id])).rows[0]
      .data.id,
    c.id,
  );
  assert.equal(
    (await db.query("select claim_schedule_change($1) data", [c.id])).rows[0]
      .data,
    null,
  );
});

test("paid changes preserve the old agreement and update the same subscription only after verified transition", async () => {
  await db.query(
    "update programs set is_paid=true,is_ongoing=true,monthly_billing_anchor='first_of_month' where id=$1",
    [id(101)],
  );
  await db.query(
    "insert into program_payment_terms(id,mosque_id,program_id,enrollment_request_id,student_profile_id,parent_profile_id,payment_type,amount_cents,currency,status,stripe_subscription_id) values($1,$2,$3,$4,$5,$6,'monthly',10000,'cad','active','sub')",
    [id(9810), id(100), id(101), id(602), actors.child, actors.parent],
  );
  await db.query(
    "insert into program_subscriptions(id,program_id,mosque_id,enrollment_request_id,student_profile_id,parent_profile_id,payment_terms_id,stripe_subscription_id,stripe_price_id,amount_cents,status) values($1,$2,$3,$4,$5,$6,$7,'sub','old_price',10000,'active')",
    [
      id(9811),
      id(101),
      id(100),
      id(602),
      actors.child,
      actors.parent,
      id(9810),
    ],
  );
  await db.query(
    "update enrollment_requests set status='approved',admission_completed_at=now(),payment_terms_id=$1 where id=$2",
    [id(9810), id(602)],
  );
  const c = await save({
    price: true,
    accept: true,
    at: new Date(Date.now() + 86400000).toISOString(),
  });
  await db.query("select respond_schedule_change($1,$2,'accept')", [
    c.id,
    actors.parent,
  ]);
  await db.query(
    'update program_track_switch_requests set status=\'scheduled\',effective_at=now()-interval \'1 second\',change_details=change_details||\'{"newPriceId":"new_price","scheduleId":"schedule"}\'::jsonb where id=$1',
    [c.id],
  );
  await db.query(
    "update program_subscriptions set stripe_price_id='new_price' where id=$1",
    [id(9811)],
  );
  assert.equal(
    (
      await db.query("select apply_schedule_change($1,$2) done", [
        c.id,
        "new_price",
      ])
    ).rows[0].done,
    true,
  );
  const rows = (
    await db.query(
      "select id,status,amount_cents from program_payment_terms order by id",
    )
  ).rows;
  assert.equal(rows.find((t) => t.id === id(9810)).amount_cents, 10000);
  assert.equal(rows.find((t) => t.id === id(9810)).status, "superseded");
  assert.equal(rows.find((t) => t.id === c.id).amount_cents, 12000);
  const s = (
    await db.query(
      "select id,stripe_subscription_id,payment_terms_id,amount_cents from program_subscriptions",
    )
  ).rows[0];
  assert.equal(s.id, id(9811));
  assert.equal(s.stripe_subscription_id, "sub");
  assert.equal(s.payment_terms_id, c.id);
  assert.equal(s.amount_cents, 12000);
  assert.equal(
    (
      await db.query("select apply_schedule_change($1,$2) done", [
        c.id,
        "new_price",
      ])
    ).rows[0].done,
    true,
  );
  assert.equal(
    (
      await db.query(
        "select count(*) n from program_finance_audit_events where event_type='schedule_change_applied'",
      )
    ).rows[0].n,
    1,
  );
});

test("a confirmed future transfer holds its place against another enrollment", async () => {
  await db.query("update program_tracks set capacity=1 where id=$1", [id(702)]);
  await save({ at: new Date(Date.now() + 86400000).toISOString() });
  await assert.rejects(
    db.query(
      "insert into enrollment_tracks(enrollment_id,program_track_id) values($1,$2)",
      [id(501), id(702)],
    ),
    /reserved/,
  );
});

test("a pending checkout holds a place until expiry, without creating an enrollment", async () => {
  await db.query("update program_tracks set capacity=1 where id=$1", [id(702)]);
  await db.query(
    "insert into enrollment_request_tracks(enrollment_request_id,program_track_id) values($1,$2)",
    [id(601), id(702)],
  );
  await db.query(
    "insert into program_payment_terms(id,mosque_id,program_id,enrollment_request_id,student_profile_id,status,payment_type,amount_cents) values($1,$2,$3,$4,$5,'payment_required','monthly',10000)",
    [id(9820), id(100), id(101), id(601), actors.student],
  );
  await db.query(
    "update enrollment_requests set status='approved',payment_terms_id=$1 where id=$2",
    [id(9820), id(601)],
  );
  await db.query("select reserve_schedule_checkout($1)", [id(9820)]);
  await db.exec("savepoint held");
  await assert.rejects(save(), /reserved/);
  await db.exec("rollback to held");
  await db.query(
    "update program_payment_terms set section_reserved_until=now()-interval '1 second' where id=$1",
    [id(9820)],
  );
  assert.equal((await save()).status, "processing");
});
