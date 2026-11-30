// Apply only a fresh, reviewed audit manifest. No direct Supabase writes.
import Stripe from 'stripe';
import {createClient} from '@supabase/supabase-js';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {calendarAlignmentPlan} from './lib/calendar-alignment.mjs';
const arg=name=>process.argv.find(a=>a.startsWith(`--${name}=`))?.slice(name.length+3);
if(!process.argv.includes('--apply')||!arg('manifest')||!arg('reviewed-sha256'))throw Error('Requires --apply, --manifest and --reviewed-sha256.');
const contents=await readFile(arg('manifest'),'utf8');
const digest=createHash('sha256').update(contents).digest('hex');
if(digest!==arg('reviewed-sha256'))throw Error('The manifest changed after review.');
const report=JSON.parse(contents);
if(report.needsReview.length||Date.now()-Date.parse(report.checkedAt)>30*60*1000||Date.parse(report.checkedAt)>Date.now()+60000)throw Error('Audit must be fresh and have no unresolved records.');
if(!report.changes.length||report.changes.length>20)throw Error('Unexpected correction count.');
if(!process.env.NEXT_PUBLIC_SUPABASE_URL?.includes('zkkfqwpmjlhlmwrykgrn.supabase.co'))throw Error('Unexpected database.');
const db=createClient(process.env.NEXT_PUBLIC_SUPABASE_URL,process.env.SUPABASE_SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
const stripe=new Stripe(process.env.STRIPE_SECRET_KEY,{timeout:15000,maxNetworkRetries:0});
if((await stripe.accounts.retrieve()).id!=='acct_1Sk8ptPwBs25qQGP')throw Error('Unexpected Stripe account.');
const prepared=[];
const invoiceEvidence=invoices=>invoices.data.map(i=>({id:i.id,status:i.status,paid:i.amount_paid,remaining:i.amount_remaining,total:i.total})).sort((a,b)=>a.id.localeCompare(b.id));
// Verify the entire cohort again before the first live write.
for(const expected of report.changes){
  const {data:row,error}=await db.from('program_subscriptions').select('*,programs!inner(monthly_billing_anchor,schedule_timezone,is_ongoing)').eq('id',expected.localSubscriptionId).single();
  if(error)throw error;
  if(row.stripe_subscription_id!==expected.subscriptionId||row.amount_cents!==expected.approvedCents||row.payment_type!=='monthly'||row.payment_waived||row.payment_paused||row.programs.monthly_billing_anchor!=='first_of_month'||!row.programs.is_ongoing)throw Error(`Local billing changed: ${expected.name}`);
  const options=process.env.STRIPE_CONNECT_PLATFORM==='true'&&row.stripe_account_id?{stripeAccount:row.stripe_account_id}:undefined;
  const sub=await stripe.subscriptions.retrieve(row.stripe_subscription_id,undefined,options);
  if(!sub.livemode)throw Error('Expected reviewed live subscription.');
  if((sub.metadata.program_id&&sub.metadata.program_id!==row.program_id)||(sub.metadata.student_profile_id&&sub.metadata.student_profile_id!==row.student_profile_id))throw Error('Stripe enrollment metadata does not match the local record.');
  const {data:terms,error:termsError}=await db.from('program_payment_terms').select('amount_cents,status').eq('id',row.payment_terms_id).single();
  if(termsError||terms.amount_cents!==expected.approvedCents||['superseded','cancelled','ended','waived'].includes(terms.status))throw Error('Approved payment terms changed after review.');
  const existing=sub.schedule?await stripe.subscriptionSchedules.retrieve(typeof sub.schedule==='string'?sub.schedule:sub.schedule.id,undefined,options):null;
  if(existing && (existing.metadata.madrasa_calendar_alignment!=='v1'||existing.metadata.manifest_sha256!==digest))throw Error('An unrelated schedule already exists.');
  const plan=calendarAlignmentPlan({...sub,schedule:null},expected.approvedCents,row.programs.schedule_timezone||'UTC');
  if(!plan||plan.priceId!==expected.priceId||plan.bridgeCents!==expected.bridgeCents||new Date(plan.end*1000).toISOString()!==expected.bridgeStart||new Date(plan.anchor*1000).toISOString()!==expected.firstFullPayment)throw Error(`Stripe plan changed: ${expected.name}`);
  const invoices=await stripe.invoices.list({subscription:sub.id,limit:100},options);
  if(invoices.has_more)throw Error('Invoice audit bound exceeded.');
  const current=invoices.data.find(i=>i.id===expected.currentInvoice.id);
  if(!current||!['paid','open','uncollectible'].includes(current.status))throw Error('The current invoice changed or disappeared.');
  const preview=await stripe.invoices.createPreview({customer:typeof sub.customer==='string'?sub.customer:sub.customer.id,schedule_details:{end_behavior:'release',phases:plan.phases.slice(1)}},options);
  const positive=preview.lines.data.filter(l=>l.amount>0);
  if(preview.amount_due!==plan.bridgeCents||preview.total!==plan.bridgeCents||positive.length!==1||positive[0].period.start!==plan.end||positive[0].period.end!==plan.anchor)throw Error('Stripe preview changed.');
  prepared.push({expected,sub,options,plan,existing,before:invoiceEvidence(invoices)});
}
for(const p of prepared){
  let schedule=p.existing,configured=Boolean(p.existing);
  try{
    if(!schedule)schedule=await stripe.subscriptionSchedules.create({from_subscription:p.sub.id},{...p.options,idempotencyKey:`calendar-attach:${p.sub.id}:${p.plan.end}:v1`});
    const updated=await stripe.subscriptionSchedules.update(schedule.id,{end_behavior:'release',proration_behavior:'none',metadata:{madrasa_calendar_alignment:'v1',manifest_sha256:digest,source_subscription:p.sub.id,bridge_cents:String(p.plan.bridgeCents),first_full_payment:String(p.plan.anchor)},phases:p.plan.phases},{...p.options,idempotencyKey:`calendar-configure:${p.sub.id}:${p.plan.end}:v1`});
    configured=true;
    assert.equal(updated.end_behavior,'release');
    assert.equal(updated.phases.length,3);
    assert.equal(updated.phases[0].end_date,p.plan.end);
    assert.equal(updated.phases[1].start_date,p.plan.end);
    assert.equal(updated.phases[1].end_date,p.plan.anchor);
    assert.equal(updated.phases[1].add_invoice_items.length,1);
    assert.equal(updated.phases[2].start_date,p.plan.anchor);
    assert.equal(updated.phases[2].items[0].price,p.plan.priceId);
    const refreshed=await stripe.subscriptions.retrieve(p.sub.id,undefined,p.options);
    assert.equal(refreshed.items.data[0].price.id,p.plan.priceId,'Current price must not change');
    assert.equal(refreshed.items.data[0].current_period_end,p.plan.end,'Current coverage must not change');
    const invoices=await stripe.invoices.list({subscription:p.sub.id,limit:100},p.options);
    assert.deepEqual(invoiceEvidence(invoices),p.before,'Scheduling must not create, collect or alter invoices');
    console.log(JSON.stringify({name:p.expected.name,scheduleId:updated.id,bridgeCents:p.plan.bridgeCents,firstFullPayment:p.expected.firstFullPayment,noImmediateChargeVerified:true,existingInvoicesPreserved:true}));
  }catch(error){
    // An attachment without its future phases is harmless but should not linger.
    // Never auto-release a configured schedule on an ambiguous response.
    if(schedule&&!configured){
      const latest=await stripe.subscriptionSchedules.retrieve(schedule.id,undefined,p.options).catch(()=>null);
      if(latest&&latest.metadata.madrasa_calendar_alignment!=='v1')await stripe.subscriptionSchedules.release(schedule.id,undefined,p.options).catch(()=>{});
    }
    throw Error(`Stopped at ${p.expected.name}; inspect Stripe before retrying: ${error.message}`);
  }
}
