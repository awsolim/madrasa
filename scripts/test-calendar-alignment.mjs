// Explicit sandbox integration test. Never connects to Supabase or live Stripe.
import Stripe from 'stripe';
import assert from 'node:assert/strict';
import { calendarAlignmentPlan,firstAtNineAfter } from './lib/calendar-alignment.mjs';
if(!process.env.STRIPE_SECRET_KEY?.startsWith('sk_test_'))throw Error('A Stripe sandbox key is required.');
const stripe=new Stripe(process.env.STRIPE_SECRET_KEY,{timeout:15000,maxNetworkRetries:0});
const stamp=value=>Date.parse(value)/1000;
async function advance(clock,time){
  await stripe.testHelpers.testClocks.advance(clock,{frozen_time:time});
  for(let i=0;i<60;i++){
    const state=await stripe.testHelpers.testClocks.retrieve(clock);
    if(state.status==='ready')return;
    await new Promise(resolve=>setTimeout(resolve,500));
  }
  throw Error('Test clock did not settle.');
}
for(const pastDue of process.argv.includes('--past-due-only')?[true]:process.argv.includes('--cancel-only')?[false]:[false,true]){
  const amount=pastDue?6000:10000;
  const start=stamp(pastDue?'2026-10-29T21:03:12Z':'2026-11-13T03:58:31Z');
  const clock=await stripe.testHelpers.testClocks.create({frozen_time:start,name:'Madrasa calendar alignment verification'});
  let product,price;
  try{
    product=await stripe.products.create({name:'Sandbox calendar alignment verification',metadata:{madrasa_test:'calendar_alignment'}});
    price=await stripe.prices.create({product:product.id,currency:'cad',unit_amount:amount,recurring:{interval:'month'}});
    const customer=await stripe.customers.create({test_clock:clock.id,name:'Sandbox alignment fixture',metadata:{madrasa_test:'calendar_alignment'}});
    const method=await stripe.paymentMethods.attach('pm_card_visa',{customer:customer.id});
    await stripe.customers.update(customer.id,{invoice_settings:{default_payment_method:method.id}});
    let sub=await stripe.subscriptions.create({customer:customer.id,items:[{price:price.id}],payment_behavior:'error_if_incomplete'});
    if(pastDue){
      const declined=await stripe.paymentMethods.attach('pm_card_chargeCustomerFail',{customer:customer.id});
      await stripe.customers.update(customer.id,{invoice_settings:{default_payment_method:declined.id}});
      await advance(clock.id,stamp('2026-11-29T23:04:00Z'));
      sub=await stripe.subscriptions.retrieve(sub.id);
      assert.equal(sub.status,'past_due');
    }
    const plan=calendarAlignmentPlan(sub,amount,'America/Resolute');
    const before=await stripe.invoices.list({subscription:sub.id,limit:20});
    const beforeEvidence=before.data.map(i=>[i.id,i.status,i.amount_paid,i.amount_remaining]);
    const schedule=await stripe.subscriptionSchedules.create({from_subscription:sub.id});
    await stripe.subscriptionSchedules.update(schedule.id,{end_behavior:'release',proration_behavior:'none',phases:plan.phases});
    const after=await stripe.invoices.list({subscription:sub.id,limit:20});
    assert.deepEqual(after.data.map(i=>[i.id,i.status,i.amount_paid,i.amount_remaining]),beforeEvidence,'Scheduling must not create/charge/alter an invoice');
    if(process.argv.includes('--cancel-only')){
      const canceled=await stripe.subscriptions.cancel(sub.id);
      assert.equal(canceled.status,'canceled');
      assert.equal((await stripe.subscriptionSchedules.retrieve(schedule.id)).status,'canceled');
      assert.deepEqual((await stripe.invoices.list({subscription:sub.id,limit:20})).data.map(i=>[i.id,i.status,i.amount_paid,i.amount_remaining]),beforeEvidence);
      console.log(JSON.stringify({withdrawalCancellationVerified:true,futureScheduleCanceled:true,noExtraInvoice:true}));
      continue;
    }
    if(pastDue){
      await stripe.customers.update(customer.id,{invoice_settings:{default_payment_method:method.id}});
      const unpaid=after.data.find(i=>i.status==='open');
      await stripe.invoices.pay(unpaid.id);
    }
    await advance(clock.id,plan.end+7200);
    const bridge=(await stripe.invoices.list({subscription:sub.id,limit:20})).data.find(i=>i.created>=plan.end);
    assert.ok(bridge,'Bridge invoice exists');
    assert.equal(bridge.status,'paid');
    assert.equal(bridge.amount_paid,plan.bridgeCents);
    const positive=bridge.lines.data.filter(l=>l.amount>0);
    assert.equal(positive.length,1);
    assert.equal(positive[0].period.start,plan.end);
    assert.equal(positive[0].period.end,plan.anchor);
    assert.equal(bridge.parent.subscription_details.metadata.calendar_alignment_phase,'bridge');
    console.log(JSON.stringify({scenario:pastDue?'past_due':'paid',schedulingCharge:0,bridgeCents:bridge.amount_paid,bridgeDatesVerified:true,existingInvoicesPreserved:true}));
    await advance(clock.id,plan.anchor+7200);
    const january=(await stripe.invoices.list({subscription:sub.id,limit:20})).data.find(i=>i.created>=plan.anchor);
    assert.equal(january.amount_paid,amount);
    assert.equal(january.lines.data.filter(l=>l.amount>0)[0].period.start,plan.anchor);
    const february=firstAtNineAfter(plan.anchor,'America/Resolute');
    await advance(clock.id,february+7200);
    const normal=await stripe.subscriptions.retrieve(sub.id);
    assert.equal(normal.schedule,null);
    assert.equal(normal.items.data[0].price.id,price.id);
    const febInvoice=(await stripe.invoices.list({subscription:sub.id,limit:20})).data.find(i=>i.created>=february);
    assert.equal(febInvoice.amount_paid,amount);
    console.log(JSON.stringify({scenario:pastDue?'past_due':'paid',januaryCents:january.amount_paid,februaryCents:febInvoice.amount_paid,scheduleReleased:true}));
  }finally{
    await stripe.testHelpers.testClocks.del(clock.id);
    if(price)await stripe.prices.update(price.id,{active:false});
    if(product)await stripe.products.update(product.id,{active:false});
  }
}
