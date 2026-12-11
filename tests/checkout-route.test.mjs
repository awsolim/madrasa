import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import { monthlyCheckoutPlan, monthlyCheckoutTiming, monthlyOpeningLineItems, monthlyOpeningMetadata } from '../src/lib/stripe/billing-anchor.ts';
import { profileCompletion } from './helpers/profile-completion.mjs';
import * as billingMonth from '../src/lib/finance/billing-month.ts';
import {serverOpening,opening} from './helpers/opening-tuition.mjs';

const code = ts.transpileModule(await readFile(new URL('../src/app/api/stripe/checkout/route.ts',import.meta.url),'utf8'),{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
}).outputText;

function checkout(options={}) {
  const calls={prices:[],sessions:[],expired:[],saved:[],terms:[],logs:[],idempotency:[],rpc:[],coupons:[]};
  const application={id:'request',program_id:'program',mosque_id:'mosque',student_profile_id:'child',parent_profile_id:'parent',status:'approved',admission_completed_at:null,...options.application};
  const program={id:'program',mosque_id:'mosque',stripe_product_id:'prod_synthetic',publication_status:'published',lifecycle_status:'active',schedule_timezone:'UTC',...options.program};
  const terms={id:'terms',status:'payment_required',payment_type:'monthly',amount_cents:10000,currency:'cad',monthly_billing_anchor:'signup_date',...options.terms};
  const db={rpc:async(name,args)=>{calls.rpc.push({name,args});return{error:options.saveError??null,data:true}},auth:{getUser:async()=>({data:{user:options.user===null?null:{id:options.user??'parent',email:'parent@example.test'}},error:null})},from:table=>{
    const query={select(){return this;},eq(){return this;},update(){return this},then(resolve){return Promise.resolve({error:null}).then(resolve)},
      async maybeSingle(){return {data:table==='enrollment_requests'?application:table==='parent_child_links'?(options.unlinked?null:{id:'family-link'}):table==='programs'?program:table==='mosques'?{slug:'demo',stripe_account_id:null}:table==='profiles'?{email:'parent@example.test',full_name:'Parent Name',account_type:'parent',phone_number:'+17805551234',gender:'male',date_of_birth:'1980-01-01',...options.profile}:options.existing??null,error:table==='profiles'?options.profileError??null:table==='parent_child_links'?options.familyError??null:table==='program_subscriptions'?options.subscriptionError??null:null};},
      async single(){return {data:options.closedDuringCheckout?{...program,lifecycle_status:'paused',access_ends_at:'2026-11-27T00:00:00Z'}:program,error:null};},
      async upsert(value){calls.saved.push(value);return {error:options.saveError??null};},
    };return query;}};
  const exports={};
  vm.runInNewContext(code,{exports,Response,Error,require:name=>{
    if(name.endsWith('/stripe/server')) return {getStripe:()=>({coupons:{create:async(value,requestOptions)=>{calls.coupons.push(value);calls.idempotency.push(requestOptions);return{id:'coupon_opening'}}},prices:{create:async(value,requestOptions)=>{calls.prices.push(value);calls.idempotency.push(requestOptions);return {id:'price_synthetic'};}},checkout:{sessions:{create:async(value,requestOptions)=>{calls.sessions.push(value);calls.idempotency.push(requestOptions);return {id:'cs_synthetic',url:'https://checkout.stripe.com/synthetic',amount_total:options.stripeTotal??options.openingQuote?.totalCents??10000};},expire:async id=>{calls.expired.push(id);}}}}),shouldUseStripeConnect:()=>false};
    if(name.endsWith('/stripe/checkout-url')) return {getCheckoutOrigin:()=> 'https://demo.madrasa.ca',getRegistrationConfirmationPath:()=>'/registration/request'};
    if(name.endsWith('/finance/payment-terms')) return {ensurePaymentTermsForRequest:async()=>terms,markPaymentTermsCheckoutStarted:async(_db,value)=>{calls.terms.push(value);if(options.termsError)throw options.termsError;}};
    if(name.endsWith('/programs/status')) return {toProgramStatusFields:p=>({publicationStatus:p.publication_status,lifecycleStatus:p.lifecycle_status})};
    if(name.endsWith('/supabase/service')) return {createSupabaseServiceClient:()=>db};
    if(name.endsWith('/monitoring/log-error')) return {logServerError:async(_db,value)=>calls.logs.push(value)};
    if(name.endsWith('/stripe/billing-anchor')) return {monthlyCheckoutTiming,monthlyOpeningLineItems,monthlyOpeningMetadata,monthlyCheckoutPlan:program=>monthlyCheckoutPlan(program,options.now??new Date('2026-11-27T18:00:00Z'))};
    if(name.endsWith('/profile-completion'))return profileCompletion;
    if(name.endsWith('/finance/billing-month'))return billingMonth;
    if(name.endsWith('/finance/cycle-adjustment-server'))return {openingCycleAdjustment:async()=>options.openingAdjustment??null};
    if(name.endsWith('/finance/opening-tuition-server'))return{...serverOpening(),prepareOpeningCheckout:async()=>options.openingQuote?{quote:options.openingQuote,existingUrl:options.existingUrl??null}:null};
    throw Error('Unexpected dependency '+name);
  }});
  return {calls,run:()=>exports.POST(new Request('https://demo.madrasa.ca/api/stripe/checkout',{method:'POST',headers:options.guest?{}:{authorization:'Bearer synthetic','content-type':'application/json'},body:JSON.stringify({enrollmentRequestId:'request',openingMonth:options.openingQuote?.currentMonth,openingTotalCents:options.previewTotal??options.openingQuote?.totalCents})}))};
}

function openingQuote(settlement='due',month='2027-01') {
 const policy={month:'2026-12',amountCents:7500,settlement};
 return{...opening.openingTuitionPlan(policy,10000,'UTC',new Date(`${month}-10T18:00:00Z`)),id:'operation',productId:'prod',title:'Quran',renewalAt:Date.parse('2027-02-01T09:00:00Z')/1000,metadata:opening.openingTuitionMetadata(policy,10000,'UTC',month)};
}
test('existing-student checkout itemizes exact opening tuition and catch-up months beside the deferred recurring price',async()=>{
 const h=checkout({openingQuote:openingQuote()});assert.equal((await h.run()).status,200);
 const session=h.calls.sessions[0];assert.equal(session.line_items.length,3);
 assert.deepEqual(Array.from(session.line_items.slice(1),l=>l.price_data.unit_amount),[7500,10000]);
 assert.equal(session.subscription_data.billing_cycle_anchor,Date.parse('2027-02-01T09:00:00Z')/1000);
 assert.equal(session.subscription_data.trial_end,undefined);
 assert.equal(session.subscription_data.proration_behavior,'create_prorations');
 assert.equal(h.calls.coupons[0].duration,'once');assert.equal(h.calls.coupons[0].percent_off,100);
 assert.deepEqual(Array.from(h.calls.coupons[0].applies_to.products),['prod']);
 assert.equal(session.discounts[0].coupon,'coupon_opening');
 assert.match(session.custom_text.submit.message,/175\.00 due now/);
 assert.equal(h.calls.rpc[0].name,'record_opening_checkout');assert.equal(h.calls.saved.length,0);
 assert.deepEqual(h.calls.idempotency.map(o=>o.idempotencyKey),['opening-coupon:operation','opening-price:operation','opening-checkout:operation']);
});
test('an externally paid first month is not charged again, but subsequent months are charged',async()=>{
 const h=checkout({openingQuote:openingQuote('external')});assert.equal((await h.run()).status,200);
 assert.equal(h.calls.sessions[0].line_items.length,2);assert.equal(h.calls.sessions[0].line_items[1].price_data.unit_amount,10000);
 const first=checkout({openingQuote:openingQuote('waiver','2026-12')});assert.equal((await first.run()).status,200);
 assert.equal(first.calls.sessions[0].line_items.length,1);assert.equal(first.calls.sessions[0].payment_method_collection,'always');
 assert.equal(first.calls.sessions[0].subscription_data.proration_behavior,'none');assert.equal(first.calls.coupons.length,0);
});
test('resuming an open custom checkout does not create another Stripe session or price',async()=>{
 const h=checkout({openingQuote:openingQuote(),existingUrl:'https://checkout.stripe.test/existing'});assert.equal((await h.run()).status,200);assert.equal(h.calls.sessions.length,0);assert.equal(h.calls.prices.length,0);
});
test('month-end custom checkout uses the next first directly, with no minimum-length trial',async()=>{
 const quote={...openingQuote(),...opening.openingTuitionPlan({month:'2027-01',amountCents:10000,settlement:'due'},10000,'UTC',new Date('2027-01-31T18:00:00Z'))};
 const h=checkout({openingQuote:quote});assert.equal((await h.run()).status,200);
 assert.equal(h.calls.sessions[0].subscription_data.trial_end,undefined);
 assert.equal(h.calls.sessions[0].subscription_data.billing_cycle_anchor,Date.parse('2027-02-01T09:00:00Z')/1000);
 assert.equal(h.calls.coupons[0].applies_to.products[0],quote.productId);
 for(const item of h.calls.sessions[0].line_items.slice(1))assert.equal(item.price_data.product,undefined,'tuition items use distinct inline products and cannot receive the recurring-product discount');
});
test('early-month exact tuition uses a deferred recurring item without exceeding Stripe’s first-period anchor limit',async()=>{
 const h=checkout({openingQuote:{...openingQuote('due','2026-12'),useTrial:true}});assert.equal((await h.run()).status,200);const session=h.calls.sessions[0];assert.equal(session.subscription_data.trial_end,Date.parse('2027-02-01T09:00:00Z')/1000);assert.equal(session.subscription_data.billing_cycle_anchor,undefined);assert.equal(h.calls.coupons.length,0);assert.equal(session.line_items[1].price_data.unit_amount,7500);
});
test('failed atomic custom persistence expires the session before any payment link is returned',async()=>{
 const h=checkout({openingQuote:openingQuote(),saveError:{message:'approval changed'}});assert.equal((await h.run()).status,500);assert.deepEqual(h.calls.expired,['cs_synthetic']);
});
test('Stripe must confirm the exact approved opening total before the customer receives a checkout link',async()=>{
 const h=checkout({openingQuote:openingQuote(),stripeTotal:18000});const response=await h.run();assert.equal(response.status,500);assert.deepEqual(h.calls.expired,['cs_synthetic']);assert.equal(h.calls.rpc.length,0);assert.match((await response.json()).error,/did not match/);
});

for(const [kind,mode,interval] of [['monthly','subscription','month'],['annual','subscription','year'],['pay_in_full','payment',null]]) {
  test(`${kind} checkout preserves the approved price and only returns Stripe after local persistence`,async()=>{
    const {calls,run}=checkout({terms:{payment_type:kind,amount_cents:12500}});
    const response=await run();assert.equal(response.status,200);
    assert.equal((await response.json()).url,'https://checkout.stripe.com/synthetic');
    assert.equal(calls.prices[0].unit_amount,12500);
    assert.equal(calls.prices[0].recurring?.interval??null,interval);
    assert.equal(calls.sessions[0].mode,mode);
    assert.equal(calls.saved[0].status,'checkout_started');
    assert.equal(calls.terms.length,1);assert.equal(calls.expired.length,0);
  });
}
test('a director opening-month waiver still requires subscription Checkout and saves the full ongoing price',async()=>{
  const now=new Date();
  const adjustment={id:'opening-exception',month:billingMonth.billingMonth(now,'UTC'),reason:'Director-approved opening month'};
  const h=checkout({now,program:{monthly_billing_anchor:'first_of_month'},openingAdjustment:adjustment});
  assert.equal((await h.run()).status,200);
  const session=h.calls.sessions[0];
  assert.equal(session.mode,'subscription');assert.equal(session.payment_method_collection,'always');assert.equal(session.line_items.length,1);
  assert.equal(session.subscription_data.proration_behavior,'none');assert.equal(session.metadata.cycle_adjustment_id,adjustment.id);assert.equal(session.metadata.waiver_reason,adjustment.reason);
  assert.equal(h.calls.saved[0].status,'checkout_started');assert.equal(h.calls.saved[0].amount_cents,10000);
});
for(const [label,options,status] of [
  ['guest',{guest:true},401],['different family',{user:'outsider'},403],
  ['pending application',{application:{status:'pending'}},409],
  ['already completed',{application:{admission_completed_at:'2026-11-27T00:00:00Z'}},409],
  ['paused class',{program:{lifecycle_status:'paused'}},409],
  ['existing active subscription',{existing:{status:'active'}},409],
  ['unlinked child',{unlinked:true},403],
  ['different masjid',{program:{mosque_id:'another-mosque'}},409],
  ['past-due subscription',{existing:{status:'past_due'}},409],
  ['unpaid subscription',{existing:{status:'unpaid'}},409],
  ['waived registration',{terms:{payment_type:'waived'}},409],
  ['invalid approved amount',{terms:{amount_cents:0}},409],
  ['incomplete Google profile',{profile:{account_type:null,phone_number:null}},409],
  ['missing parent phone',{profile:{phone_number:null}},409],
])test(`checkout blocks ${label} before contacting Stripe`,async()=>{
  const {calls,run}=checkout(options);assert.equal((await run()).status,status);assert.equal(calls.prices.length,0);assert.equal(calls.sessions.length,0);
});
for(const errorField of ['familyError','subscriptionError'])test(`checkout fails closed when ${errorField} cannot be checked`,async()=>{
  const h=checkout({[errorField]:{message:'Connection timed out'}});
  assert.equal((await h.run()).status,500);assert.equal(h.calls.sessions.length,0);assert.equal(h.calls.prices.length,0);
});
test('an adult self-registration does not require a parent-child link',async()=>{
  const h=checkout({application:{student_profile_id:'parent',parent_profile_id:null},unlinked:true});
  assert.equal((await h.run()).status,200);
});
test('abandoned checkout does not prevent a fresh checkout attempt',async()=>{
  const {run}=checkout({existing:{status:'checkout_started'}});assert.equal((await run()).status,200);
});
test('restarting after cancellation cannot attach the old subscription lifecycle to the new checkout',async()=>{
  const h=checkout({existing:{status:'canceled',stripe_subscription_id:'sub_old',stripe_customer_id:'cus_old',ended_at:'2026-12-01',current_period_end:'2027-01-01',cancel_at_period_end:true}});
  assert.equal((await h.run()).status,200);
  const saved=h.calls.saved[0];
  for(const field of ['stripe_subscription_id','stripe_customer_id','stripe_subscription_schedule_id','ended_at','current_period_start','current_period_end','payment_paused_until','payment_waived_reason','payment_waived_at'])assert.equal(saved[field],null,field);
  assert.equal(saved.payment_paused,false);assert.equal(saved.payment_waived,false);
  assert.equal(saved.cancel_at_period_end,false);assert.equal(saved.stripe_checkout_session_id,'cs_synthetic');
});
test('a failed profile read is a connection error, not an incomplete-profile decision',async()=>{
  const h=checkout({profileError:{message:'Connection timed out'}});
  const response=await h.run();assert.equal(response.status,500);
  assert.equal((await response.json()).code,undefined);
  assert.equal(h.calls.sessions.length,0);
});
test('database rejection expires the unused session and logs the real PostgREST diagnostic',async()=>{
  const {calls,run}=checkout({saveError:{message:'subscription status violates constraint',code:'23514'}});
  const response=await run();assert.equal(response.status,500);assert.equal((await response.json()).url,undefined);
  assert.deepEqual(calls.expired,['cs_synthetic']);assert.equal(calls.logs[0].message,'subscription status violates constraint');assert.equal(calls.logs[0].context.code,'23514');assert.equal(calls.terms.length,0);
});
test('failure to save payment terms expires checkout rather than letting payment proceed',async()=>{
  const {calls,run}=checkout({termsError:{message:'payment terms write failed',code:'XX000'}});
  assert.equal((await run()).status,500);assert.deepEqual(calls.expired,['cs_synthetic']);
});
test('a class ending during preparation invalidates the checkout before returning its URL',async()=>{
  const {calls,run}=checkout({closedDuringCheckout:true});assert.equal((await run()).status,500);assert.deepEqual(calls.expired,['cs_synthetic']);
});

test('Al Tarteel November registration waives the opening invoice and saves a card for December without changing approved price',async()=>{
  const {calls,run}=checkout({program:{id:'6cb4630d-5d08-4f36-9b5b-35b59e8e8620',schedule_timezone:'America/Resolute'},terms:{monthly_billing_anchor:'first_of_month'}});
  assert.equal((await run()).status,200);
  assert.equal(calls.prices[0].unit_amount,10000);
  const session=calls.sessions[0];
  assert.equal(session.payment_method_collection,'always');
  assert.equal(session.subscription_data.billing_cycle_anchor,1796137200);
  assert.equal(session.subscription_data.proration_behavior,'none');
  assert.equal(session.metadata.opening_period_waived,'true');
  assert.match(session.custom_text.submit.message,/No payment today/);
  assert.equal(calls.saved[0].amount_cents,10000);
});
test('the November exception does not affect another class before the cutoff or an annual subscription',async()=>{
  const other=checkout({now:new Date('2026-11-15T18:00:00Z'),terms:{monthly_billing_anchor:'first_of_month'}});
  assert.equal((await other.run()).status,200);
  assert.equal(other.calls.sessions[0].subscription_data.proration_behavior,'create_prorations');
  const annual=checkout({program:{id:'6cb4630d-5d08-4f36-9b5b-35b59e8e8620'},terms:{payment_type:'annual',monthly_billing_anchor:'first_of_month'}});
  assert.equal((await annual.run()).status,200);
  assert.equal(annual.calls.sessions[0].metadata.opening_period_waived,undefined);
});

test('the current calendar policy prevents an old approval from creating anniversary billing',async()=>{
  for (const [date,proration] of [['2027-01-25T18:00:00Z','create_prorations'],['2027-01-26T18:00:00Z','none']]) {
    const fixture=checkout({now:new Date(date),program:{monthly_billing_anchor:'first_of_month'},terms:{monthly_billing_anchor:'signup_date'}});
    assert.equal((await fixture.run()).status,200);
    assert.equal(fixture.calls.sessions[0].subscription_data.proration_behavior,proration);
    assert.equal(fixture.calls.sessions[0].subscription_data.billing_cycle_anchor,Date.parse('2027-02-01T09:00:00Z')/1000);
    assert.equal(fixture.calls.prices[0].unit_amount,10000);
  }
});
test('December Al Tarteel checkout resumes normal payment immediately without carrying November waiver metadata',async()=>{
  const {calls,run}=checkout({now:new Date('2026-12-01T06:00:00Z'),program:{id:'6cb4630d-5d08-4f36-9b5b-35b59e8e8620',schedule_timezone:'America/Resolute'},terms:{monthly_billing_anchor:'first_of_month'}});
  assert.equal((await run()).status,200);
  assert.equal(calls.sessions[0].metadata.opening_period_waived,undefined);
  assert.equal(calls.sessions[0].subscription_data.proration_behavior,undefined);
  assert.equal(calls.sessions[0].custom_text,undefined);
});
for (const id of ['6cb4630d-5d08-4f36-9b5b-35b59e8e8620', 'c7ab396e-f365-4d73-bdf8-b9da59600240']) {
  test(`early-month checkout for ${id} collects exactly one full opening charge and renews on the first`, async () => {
    for (const day of ['02', '05']) {
      const { calls, run } = checkout({ now: new Date(`2026-12-${day}T18:00:00Z`), program: { id, monthly_billing_anchor: 'first_of_month', schedule_timezone: 'America/Resolute' }, terms: { amount_cents: 12500 } });
      assert.equal((await run()).status, 200);
      const session = calls.sessions[0];
      assert.equal(session.line_items.length, 2);
      assert.equal(session.line_items[1].price_data.unit_amount, 12500);
      assert.equal(session.line_items[1].price_data.recurring, undefined);
      assert.equal(session.subscription_data.trial_end, Date.parse('2027-01-01T15:00:00Z') / 1000);
      assert.equal(session.subscription_data.billing_cycle_anchor, undefined);
      assert.equal(session.subscription_data.proration_behavior, undefined);
      assert.equal(session.metadata.opening_period_full, 'true');
      assert.equal(session.metadata.opening_period_waived, undefined);
      assert.match(session.custom_text.submit.message, /full opening month/);
      assert.equal(calls.saved[0].amount_cents, 12500);
    }
  });
  test(`late-month checkout for ${id} saves a card, defers payment and keeps approved price`, async () => {
    const { calls, run } = checkout({ now: new Date('2027-01-26T18:00:00Z'), program: { id, schedule_timezone: 'America/Resolute' }, terms: { monthly_billing_anchor: 'first_of_month', amount_cents: 12500 } });
    assert.equal((await run()).status, 200);
    assert.equal(calls.prices[0].unit_amount, 12500);
    const session = calls.sessions[0];
    assert.equal(session.payment_method_collection, 'always');
    assert.equal(session.subscription_data.proration_behavior, 'none');
    assert.match(session.custom_text.submit.message, /February 1, 2027/);
    assert.doesNotMatch(session.custom_text.submit.message, /November|December/);
    assert.match(session.metadata.waiver_reason, /after the 25th/);
    assert.equal(calls.saved[0].amount_cents, 12500);
  });
}
