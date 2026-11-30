// Read-only production audit. Preview calls create no invoices or schedules.
import Stripe from 'stripe';
import { createClient } from '@supabase/supabase-js';
import { writeFile } from 'node:fs/promises';
import { calendarAlignmentPlan, localDateParts } from './lib/calendar-alignment.mjs';

if (process.argv.includes('--apply')) throw Error('This audit never applies billing changes.');
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY, { timeout:15000,maxNetworkRetries:0 });
const account = await stripe.accounts.retrieve();
if (account.id !== 'acct_1Sk8ptPwBs25qQGP') throw Error('Unexpected Stripe account.');
if (!process.env.NEXT_PUBLIC_SUPABASE_URL?.includes('zkkfqwpmjlhlmwrykgrn.supabase.co')) throw Error('Unexpected database.');
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL,process.env.SUPABASE_SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
const checked = result => { if(result.error) throw result.error; return result.data; };
const mosque = checked(await db.from('mosques').select('id').eq('slug','assiddiq').single());
const programs = checked(await db.from('programs').select('id,title,schedule_timezone,is_ongoing').eq('mosque_id',mosque.id).eq('monthly_billing_anchor','first_of_month'));
const rows = checked(await db.from('program_subscriptions').select('id,program_id,student_profile_id,stripe_subscription_id,stripe_account_id,amount_cents,currency,payment_terms_id,status').in('program_id',programs.map(p=>p.id)).eq('payment_type','monthly').not('stripe_subscription_id','is',null).not('status','in','(canceled,ended,incomplete_expired)').limit(501));
if(rows.length>500) throw Error('Audit bound exceeded.');
const profiles=checked(await db.from('profiles').select('id,full_name').in('id',[...new Set(rows.map(r=>r.student_profile_id))]));
const terms=checked(await db.from('program_payment_terms').select('id,amount_cents,monthly_billing_anchor').in('id',rows.map(r=>r.payment_terms_id).filter(Boolean)));
const report={checkedAt:new Date().toISOString(),inspected:rows.length,alreadyAligned:[],scheduled:[],changes:[],needsReview:[]};
let cursor=0;
await Promise.all(Array.from({length:4},async()=>{while(cursor<rows.length){
  const row=rows[cursor++],program=programs.find(p=>p.id===row.program_id),name=profiles.find(p=>p.id===row.student_profile_id)?.full_name ?? row.student_profile_id;
  try {
    const options=process.env.STRIPE_CONNECT_PLATFORM==='true'&&row.stripe_account_id?{stripeAccount:row.stripe_account_id}:undefined;
    const sub=await stripe.subscriptions.retrieve(row.stripe_subscription_id,undefined,options);
    const timeZone=program.schedule_timezone||'UTC';
    if (sub.items.data.length===1 && localDateParts(sub.items.data[0].current_period_end,timeZone).day===1) {report.alreadyAligned.push({name,program:program.title,status:sub.status});continue;}
    if(sub.schedule){
      const schedule=await stripe.subscriptionSchedules.retrieve(typeof sub.schedule==='string'?sub.schedule:sub.schedule.id,undefined,options);
      if(schedule.metadata.madrasa_calendar_alignment!=='v1'||schedule.metadata.source_subscription!==sub.id||schedule.end_behavior!=='release'||schedule.phases.length!==3)throw Error('An unrelated schedule needs review.');
      const bridge=schedule.phases[1],normal=schedule.phases[2];
      const expected=Number(schedule.metadata.bridge_cents);
      const normalPrice=await stripe.prices.retrieve(typeof normal.items[0].price==='string'?normal.items[0].price:normal.items[0].price.id,undefined,options);
      if(normalPrice.unit_amount!==row.amount_cents||normalPrice.currency!==row.currency)throw Error('Scheduled normal tuition differs from approved amount.');
      const next=await stripe.invoices.createPreview({subscription:sub.id},options);
      const paidLines=next.lines.data.filter(l=>l.amount>0);
      const nextPhase=schedule.current_phase.start_date>=bridge.start_date?normal:bridge;
      const nextAmount=nextPhase===normal?normalPrice.unit_amount:expected;
      if(next.amount_due!==nextAmount||paidLines.length!==1||paidLines[0].period.start!==nextPhase.start_date||paidLines[0].period.end!==nextPhase.end_date||normal.start_date!==bridge.end_date)throw Error('Scheduled invoice preview differs from the reviewed transition.');
      report.scheduled.push({name,program:program.title,status:sub.status,bridgeCents:expected,bridgeStart:new Date(bridge.start_date*1000).toISOString(),firstFullPayment:new Date(normal.start_date*1000).toISOString(),normalCents:normalPrice.unit_amount,liveUpcomingInvoiceVerified:true});
      continue;
    }
    if(!program.is_ongoing)throw Error('Fixed-duration class needs a separate end-date review.');
    const approved=terms.find(t=>t.id===row.payment_terms_id);
    if(!approved||approved.amount_cents!==row.amount_cents)throw Error('Approval and subscription amounts differ.');
    const plan=calendarAlignmentPlan(sub,approved.amount_cents,timeZone);
    const invoices=await stripe.invoices.list({subscription:sub.id,limit:100},options);
    if(invoices.has_more)throw Error('Invoice history exceeded audit bound.');
    const currentInvoice=invoices.data.find(i=>i.status!=='void'&&i.lines.data.some(l=>l.period.start===plan.start&&l.period.end===plan.end));
    if(!currentInvoice || !['paid','open','uncollectible'].includes(currentInvoice.status))throw Error('Current billed period could not be verified.');
    const preview=await stripe.invoices.createPreview({customer:typeof sub.customer==='string'?sub.customer:sub.customer.id,schedule_details:{end_behavior:'release',phases:plan.phases.slice(1)}},options);
    const positive=preview.lines.data.filter(l=>l.amount>0);
    if(preview.total!==plan.bridgeCents||preview.amount_due!==plan.bridgeCents||positive.length!==1||positive[0].period.start!==plan.end||positive[0].period.end!==plan.anchor)throw Error('Bridge preview differs from expected amount or coverage.');
    report.changes.push({name,program:program.title,timeZone,subscriptionId:sub.id,localSubscriptionId:row.id,approvedCents:plan.approvedCents,bridgeCents:plan.bridgeCents,bridgeStart:new Date(plan.end*1000).toISOString(),firstFullPayment:new Date(plan.anchor*1000).toISOString(),priceId:plan.priceId,currentInvoice:{id:currentInvoice.id,status:currentInvoice.status,remainingCents:currentInvoice.amount_remaining},unpaidInvoices:invoices.data.filter(i=>['open','uncollectible'].includes(i.status)&&i.amount_remaining>0).map(i=>({id:i.id,remainingCents:i.amount_remaining})),previewVerified:true});
  }catch(error){report.needsReview.push({name,program:program.title,error:error.message});}
}}));
for(const key of ['alreadyAligned','scheduled','changes','needsReview']) report[key].sort((a,b)=>a.name.localeCompare(b.name));
const json=JSON.stringify(report,null,2);
const out=process.argv.find(a=>a.startsWith('--out='))?.slice(6);
if(out)await writeFile(out,json+'\n',{flag:'wx'});
console.log(process.argv.includes('--summary')?JSON.stringify({...report,alreadyAligned:report.alreadyAligned.length},null,2):json);
