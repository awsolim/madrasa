import test from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import vm from 'node:vm';import ts from 'typescript';import {createHash} from 'node:crypto';
import * as status from '../src/lib/programs/enrollment-status.ts';
const serviceCode=ts.transpileModule(await readFile(new URL('../src/lib/programs/end-enrollment.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const code=ts.transpileModule(await readFile(new URL('../src/app/api/programs/[programId]/students/[studentId]/remove/route.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
function fixture({signed=true,allowed=true,finance=true,readError=false,providerError=false,saveError=false,migrationMissing=false,foreign=false,pendingSchedule=false}={}){
 const calls=[],sub={id:'sub',customer:foreign?'foreign':'cus',metadata:{},status:'active',cancel_at_period_end:false};
 const records={programs:{id:'class',title:'Quran',publication_status:'published'},enrollments:{id:'enrollment',status:'active'},program_subscriptions:{stripe_subscription_id:'sub',stripe_customer_id:'cus',payment_terms_id:'terms'},enrollment_requests:{payment_terms_id:'terms'}};
 const db={auth:{getUser:async()=>({data:{user:signed?{id:'actor'}:null}})},from(table){const q={select(){return q},eq(){return q},not(){return q},maybeSingle:async()=>({data:records[table],error:readError?Error('read'):null}),limit:async()=>({data:[{stripe_subscription_id:'sub'}],error:readError?Error('read'):null})};return q},rpc:async(name,p)=>{calls.push([name,p]);if(name==='enrollment_departure_ready')return{data:migrationMissing?null:2};if(name==='can_manage_program_finances')return{data:finance};if(name==='finish_student_enrollment'){if(migrationMissing)return{error:Error('migration missing')};if(pendingSchedule)return{error:Error('A schedule change has started.')};if(p.p_apply){if(saveError)return{error:Error('save failed')};records.enrollments.status='withdrawn';return{data:true}}return{data:false}}throw Error(name)}};
 const exports={};const dependency=name=>{
  if(name.endsWith('/programs/end-enrollment')){const service={};vm.runInNewContext(serviceCode,{exports:service,Response,Date,Error,Map,Set,JSON,require:dependency});return service;}if(name==='node:crypto')return{createHash};if(name.endsWith('/programs/auth'))return{requireProgramEnrollmentAccess:async()=>allowed?{ok:true}:{ok:false,status:403,error:'Denied'}};
  if(name.endsWith('/programs/schedule-changes'))return{assertNoScheduleChange:async()=>{if(pendingSchedule)throw Error('A schedule change is pending.');}};
  if(name.endsWith('/programs/enrollment-status'))return status;if(name.endsWith('/supabase/service'))return{createSupabaseServiceClient:()=>db};
  if(name.endsWith('/stripe/server'))return{shouldUseStripeConnect:()=>false,getStripe:()=>({subscriptions:{retrieve:async()=>sub,cancel:async(id,params)=>{calls.push(['cancel',id,params]);if(providerError)throw Error('provider unavailable');sub.status='canceled';return sub}}})};
  if(name.endsWith('/finance/payment-standing'))return{loadPaymentStanding:async()=>{calls.push(['balance']);return{check:{group:'attention',bills:[{id:'invoice',amountCents:10000}]}}}};
  if(name.endsWith('/monitoring/log-error'))return{logServerError:async()=>{}};throw Error(name);
 };vm.runInNewContext(code,{exports,Response,Date,Error,Map,Set,JSON,require:dependency});
 const run=body=>exports.POST(new Request('https://example.test/api',{method:'POST',headers:{authorization:'Bearer synthetic'},body:JSON.stringify(body)}),{params:Promise.resolve({programId:'class',studentId:'student'})});return{run,calls,records,sub};
}
test('preview cannot cancel billing; confirmation preserves existing debt and does not prorate or charge',async()=>{
 const h=fixture();const preview=await(await h.run({action:'preview'})).json();assert.equal(preview.balanceCents,10000);assert.equal(h.calls.some(c=>c[0]==='cancel'),false);
 assert.equal((await h.run({action:'confirm',confirmed:true,previewKey:preview.previewKey})).status,200);
 assert.deepEqual(structuredClone(h.calls.find(c=>c[0]==='cancel').slice(1)),['sub',{invoice_now:false,prorate:false}]);assert.equal(h.records.enrollments.status,'withdrawn');
 const finalize=h.calls.find(c=>c[0]==='finish_student_enrollment'&&c[1].p_apply);assert.deepEqual(Array.from(finalize[1].p_cancelled_ids),['sub']);assert.match(finalize[1].p_message,/unpaid balances remain payable/);
 assert.equal((await h.run({action:'confirm',confirmed:true,previewKey:preview.previewKey})).status,200);assert.equal(h.calls.filter(c=>c[0]==='cancel').length,1);
});
test('permission, read errors, foreign ownership, stale consent and missing migration prevent cancellation',async()=>{
 for(const opts of [{signed:false},{allowed:false},{readError:true},{foreign:true},{migrationMissing:true},{pendingSchedule:true}]){const h=fixture(opts);const p=await(await h.run({action:'preview'})).json();await h.run({action:'confirm',confirmed:true,previewKey:p.previewKey});assert.equal(h.calls.some(c=>c[0]==='cancel'),false)}
 const h=fixture();await h.run({action:'confirm',confirmed:true,previewKey:'stale'});assert.equal(h.calls.some(c=>c[0]==='cancel'),false);
});
test('billing-only details are not disclosed to an enrollment-only instructor',async()=>{
 const h=fixture({finance:false});const p=await(await h.run({action:'preview'})).json();assert.equal(p.balanceCents,null);assert.equal(h.calls.some(c=>c[0]==='balance'),false);
});
test('provider or finalization failures never report a successful enrollment ending',async()=>{
 for(const opts of [{providerError:true},{saveError:true}]){const h=fixture(opts);const p=await(await h.run({action:'preview'})).json();const r=await h.run({action:'confirm',confirmed:true,previewKey:p.previewKey});assert.equal(r.status,409);assert.equal(h.records.enrollments.status,'active')}
});
