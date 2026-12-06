import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import vm from 'node:vm';
const code=ts.transpileModule(await readFile(new URL('../src/app/api/programs/[programId]/payments/route.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
function fixture({signed=true,own=true,foreignInvoice=false,paid=false,ended=false,customerMismatch=false,registering=false}={}){
  const calls=[];
  const row={id:'local',program_id:'class',student_profile_id:'child',stripe_customer_id:'cus_own',stripe_subscription_id:'sub_own',currency:'cad',status:registering?'checkout_started':'active'};
  const db={auth:{getUser:async()=>({data:{user:signed?{id:'parent'}:null}})},rpc:async()=>({data:'operation'}),from(table){const q={select(){return q},eq(){return q},update(){return q},in:async()=>({data:[{id:'child',full_name:'Child'}]}),single:async()=>({data:table==='programs'?{title:'Class',mosque_id:'mosque'}:{slug:'demo'}}),maybeSingle:async()=>({data:{operation_id:'operation'}})};return q}};
  const stripe={invoices:{retrieve:async()=>({status:paid?'paid':'open',amount_remaining:paid?0:10000,customer:customerMismatch?'cus_other':'cus_own',parent:{subscription_details:{subscription:foreignInvoice?'sub_other':'sub_own'}},hosted_invoice_url:'https://invoice.stripe.com/i/own'})},checkout:{sessions:{create:async(params)=>{calls.push(['checkout',params]);return{id:'cs_setup',url:'https://checkout.stripe.com/setup'}},expire:async()=>{}}}};
  const exports={};
  vm.runInNewContext(code,{exports,Response,Date,Error,require:name=>{
    if(name.endsWith('/supabase/service'))return{createSupabaseServiceClient:()=>db};
    if(name.endsWith('/finance/family-payments'))return{ownedFamilySubscriptions:async()=>own?[row]:[],verifiedFamilySubscription:async()=>({id:'sub_own',status:ended?'canceled':'active'}),familyStripeOptions:()=>({}),canUpdateMethod:s=>s!=='canceled',stripeId:v=>typeof v==='string'?v:v?.id};
    if(name.endsWith('/stripe/server'))return{getStripe:()=>stripe};
    if(name.endsWith('/finance/check-stripe-billing'))return{checkStripeBilling:async()=>({group:'current',bills:[]})};
    if(name.endsWith('/finance/payment-reminder'))return{stripeInvoiceUrl:v=>v};
    if(name.endsWith('/email/resend'))return{getTenantAppUrl:()=> 'https://demo.madrasa.ca/portal/classes/class/payments'};
    throw Error(name);
  }});
  return{calls,get:()=>exports.GET(new Request('https://madrasa.ca/api',{headers:{authorization:'Bearer fake'}}),{params:Promise.resolve({programId:'class'})}),run:body=>exports.POST(new Request('https://madrasa.ca/api',{method:'POST',headers:{authorization:'Bearer fake',origin:'https://attacker.example'},body:JSON.stringify(body)}),{params:Promise.resolve({programId:'class'})})};
}
test('a fresh registration is not labeled ended because a legacy row carries a canceled subscription',async()=>{
 const h=fixture({registering:true,ended:true});const response=await h.get();assert.equal(response.status,200);
 const entry=(await response.json()).entries[0];assert.equal(entry.status,'checkout_started');assert.equal(entry.canUpdate,false);
 assert.equal((await h.run({subscriptionId:'local',action:'update'})).status,409);assert.equal(h.calls.length,0);
});
test('foreign children and unauthenticated users cannot start payment recovery',async()=>{
  for(const [options,status]of [[{own:false},403],[{signed:false},401]]){const h=fixture(options);assert.equal((await h.run({subscriptionId:'local',action:'update'})).status,status);assert.equal(h.calls.length,0)}
});
test('invoice must belong to this exact subscription and customer',async()=>{
  for(const options of [{foreignInvoice:true},{customerMismatch:true}]){const h=fixture(options);assert.equal((await h.run({subscriptionId:'local',action:'pay',invoiceId:'in_foreign'})).status,403)}
});
test('settled invoices are not presented as payable',async()=>{
  const h=fixture({paid:true});assert.equal((await h.run({subscriptionId:'local',action:'pay',invoiceId:'in_own'})).status,409);
});
test('payment method recovery creates setup-only Checkout for the existing customer',async()=>{
  const h=fixture();assert.equal((await h.run({subscriptionId:'local',action:'update',customer:'cus_forged'})).status,200);
  const params=h.calls[0][1];assert.equal(params.mode,'setup');assert.equal(params.customer,'cus_own');assert.equal(params.line_items,undefined);assert.equal(params.subscription_data,undefined);
  assert.equal(params.metadata.local_subscription_id,'local');assert.equal(params.metadata.operation_id,'operation');assert.match(params.success_url,/demo\.madrasa\.ca/);assert.doesNotMatch(params.success_url,/attacker/);
});
test('ended subscriptions cannot be restarted through method recovery',async()=>{
  const h=fixture({ended:true});assert.equal((await h.run({subscriptionId:'local',action:'update'})).status,409);assert.equal(h.calls.length,0);
});
