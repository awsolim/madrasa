import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import vm from 'node:vm';
const compile = async path => ts.transpileModule(await readFile(new URL('../'+path,import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const code=await compile('src/lib/finance/complete-payment-method-update.ts');
function fixture({ stale=false, completed=false, wrongCustomer=false, wrongMethod=false, failedIntent=false, wrongAccount=false, canceled=false, scheduled=false, phaseOverride=false, claimed=true }={}) {
  const calls=[];
  const row={id:'local',program_id:'class',student_profile_id:'child',stripe_customer_id:'cus_own',stripe_subscription_id:'sub_own',stripe_account_id:'acct_own'};
  const db={from(table){const q={select(){return q},eq(){return q},update(value){calls.push(['dbupdate',table,value]);return q},single:async()=>({data:row}),maybeSingle:async()=>({data:{operation_id:stale?'newer':'op',status:completed?'completed':'pending',checkout_session_id:'cs_own',actor_profile_id:'parent'}}),then(yes,no){return Promise.resolve({error:null}).then(yes,no)}};return q},rpc:async()=>({data:claimed})};
  const stripe={
    setupIntents:{retrieve:async()=>({status:failedIntent?'requires_payment_method':'succeeded',customer:wrongCustomer?'cus_other':'cus_own',payment_method:'pm_new',metadata:{operation_id:'op'}})},
    paymentMethods:{retrieve:async()=>({customer:wrongMethod?'cus_other':'cus_own'})},
    subscriptions:{update:async(...args)=>calls.push(['subscription',...args])},
    subscriptionSchedules:{retrieve:async()=>({id:'sched',status:'active',subscription:'sub_own',phases:[{default_payment_method:phaseOverride?'pm_other':null}]}),update:async(...args)=>calls.push(['schedule',...args])},
    invoices:{list:async()=>({data:[{id:'in_old',customer:'cus_own'}],has_more:false}),update:async(...args)=>calls.push(['invoice',...args])},
  };
  const exports={};
  vm.runInNewContext(code,{exports,Date,Error,require:name=>{
    if(name==='server-only')return {};
    if(name.endsWith('/stripe/server'))return{getStripe:()=>stripe,shouldUseStripeConnect:()=>true};
    if(name==='./family-payments')return{stripeId:v=>typeof v==='string'?v:v?.id??null,familyStripeOptions:()=>({stripeAccount:'acct_own'}),canUpdateMethod:s=>s!=='canceled',verifiedFamilySubscription:async()=>({id:'sub_own',status:canceled?'canceled':'past_due',schedule:scheduled?'sched':null})};
    if(name==='./audit')return{recordFinanceAuditEvent:async()=>calls.push(['audit'])};
    throw Error(name);
  }});
  return{calls,run:()=>exports.completePaymentMethodUpdate({id:'cs_own',mode:'setup',status:'complete',customer:'cus_own',setup_intent:'seti_own',metadata:{local_subscription_id:'local',operation_id:'op'}},db,wrongAccount?'acct_other':'acct_own')};
}
test('updates only the existing subscription and unpaid invoice, with no charging or repricing',async()=>{
  const h=fixture();await h.run();
  const sub=h.calls.find(c=>c[0]==='subscription');assert.equal(sub[1],'sub_own');assert.deepEqual(JSON.parse(JSON.stringify(sub[2])),{default_payment_method:'pm_new'});
  const invoice=h.calls.find(c=>c[0]==='invoice');assert.equal(invoice[1],'in_old');assert.deepEqual(JSON.parse(JSON.stringify(invoice[2])),{default_payment_method:'pm_new'});
  assert.equal(h.calls.at(-1)[2].status,'completed');
});
test('updates schedule defaults without touching phase amounts or dates',async()=>{
  const h=fixture({scheduled:true});await h.run();
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls.find(c=>c[0]==='schedule')[2])),{default_settings:{default_payment_method:'pm_new'}});
});
test('obsolete or completed events cannot overwrite a new method',async()=>{
  for(const options of [{stale:true},{completed:true}]){const h=fixture(options);await h.run();assert.equal(h.calls.length,0)}
});
test('mismatched customers, merchants, methods, failed setups and ended subscriptions fail closed',async()=>{
  for(const options of [{wrongCustomer:true},{wrongMethod:true},{failedIntent:true},{wrongAccount:true},{canceled:true},{claimed:false},{scheduled:true,phaseOverride:true}]){
    const h=fixture(options);await assert.rejects(h.run());assert.equal(h.calls.some(c=>['subscription','schedule','invoice'].includes(c[0])),false);
  }
});
