import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
const code=ts.transpileModule(await readFile(new URL('../src/app/api/mosques/[slug]/support-view/[profileId]/route.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const id='11111111-1111-1111-1111-111111111111';
function fixture({allowed=true,foreignProgram=false,foreignRow=false,paymentError=false}={}){
 const calls=[],exports={};class AccessError extends Error{constructor(message,status){super(message);this.status=status;}}
 const db={from(table){const filters={};const q={select(){return q},eq(k,v){filters[k]=v;return q},in(){return q},maybeSingle:async()=>{calls.push(['program',filters]);return{data:foreignProgram?null:{id,title:'Quran',schedule_timezone:'UTC'}}},then(yes,no){return Promise.resolve({data:[{id:'child',full_name:'Child'}]}).then(yes,no)}};return q}};
 vm.runInNewContext(code,{exports,Response,URL,Date,Error,require:name=>{
  if(name.endsWith('/supabase/service'))return{createSupabaseServiceClient:()=>db};
  if(name.endsWith('/support-view/access'))return{SupportAccessError:AccessError,supportHeaders:{'Cache-Control':'private, no-store',Vary:'Authorization'},supportUuid:v=>v===id,authorizeSupportView:async()=>{calls.push(['authorize']);if(!allowed)throw new AccessError('Admin required',403);return{mosque:{id:'mosque'},profile:{id},actorId:'admin'}}};
  if(name.endsWith('/support-view/snapshot'))return{loadSupportSnapshot:async()=>{calls.push(['snapshot']);return{profile:{id}}}};
  if(name.endsWith('/support-view/portal-data'))return{loadSupportPortal:async()=>{calls.push(['portal']);return{profile:{id},tables:{}}}};
  if(name.endsWith('/finance/family-payments'))return{ownedFamilySubscriptions:async(_db,program,target)=>{calls.push(['owned',program,target]);return[{id:'local',mosque_id:foreignRow?'other':'mosque',student_profile_id:'child',stripe_subscription_id:'sub',stripe_customer_id:'cus'}]},verifiedFamilySubscription:async()=>{calls.push(['verifyCustomer']);if(paymentError)throw Error('Stripe unavailable');return{id:'sub',status:'past_due'}},familyStripeOptions:()=>({}),canUpdateMethod:()=>true};
  if(name.endsWith('/finance/check-stripe-billing'))return{checkStripeBilling:async()=>({group:'attention',bills:[{id:'invoice',amountCents:10000}],label:'Payment outstanding'})};
  if(name.endsWith('/stripe/server'))return{getStripe:()=>({})};
  throw Error(name);
 }});
 return{calls,exports,run:program=>exports.GET(new Request(`https://madrasa.ca/api/support${program==='portal'?'?portal=1':program?'?programId='+id:''}`),{params:Promise.resolve({slug:'demo',profileId:id})})};
}
test('support endpoint exposes GET only and no-store responses',async()=>{
 const h=fixture(),response=await h.run();assert.equal(response.status,200);
 assert.equal(response.headers.get('cache-control'),'private, no-store');assert.equal(response.headers.get('vary'),'Authorization');
 for(const method of ['POST','PUT','PATCH','DELETE'])assert.equal(h.exports[method],undefined);
});
test('authorization is required for both snapshot and payment inspection',async()=>{
 for(const payments of [false,true,'portal']){const h=fixture({allowed:false});assert.equal((await h.run(payments)).status,403);assert.equal(h.calls.length,1);}
});
test('real portal bundle is authorized and served without creating a target session',async()=>{
 const h=fixture(),response=await h.run('portal');assert.equal(response.status,200);
 assert.ok(h.calls.some(c=>c[0]==='portal'));assert.equal(h.calls[0][0],'authorize');
 assert.equal(response.headers.get('cache-control'),'private, no-store');
 assert.doesNotMatch(JSON.stringify(await response.json()),/access_token|refresh_token/);
});
test('payment reads verify tenant, target ownership and Stripe customer without issuing payment links',async()=>{
 const h=fixture();const response=await h.run(true),data=await response.json();
 assert.equal(response.status,200);assert.equal(h.calls[1][1].mosque_id,'mosque');
 assert.equal(h.calls.find(call=>call[0]==='owned')[2],id);assert.ok(h.calls.some(call=>call[0]==='verifyCustomer'));
 assert.equal(data.entries[0].bills.length,1);assert.doesNotMatch(JSON.stringify(data),/hosted_invoice_url|checkout.stripe|sub_own|cus_own|access_token/);
 const foreign=fixture({foreignProgram:true});assert.equal((await foreign.run(true)).status,404);assert.equal(foreign.calls.some(call=>call[0]==='owned'),false);
 const wrong=fixture({foreignRow:true});assert.equal((await (await wrong.run(true)).json()).entries.length,0);
});
test('Stripe verification failures remain unknown instead of reporting the account paid',async()=>{
 const h=fixture({paymentError:true}),data=await (await h.run(true)).json();
 assert.equal(data.entries[0].error,true);assert.equal(data.entries[0].canUpdate,false);assert.equal(data.entries[0].check,undefined);
});
