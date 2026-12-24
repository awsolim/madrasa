import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {compile} from './helpers/opening-tuition.mjs';
import {monthTuition} from './helpers/month-tuition.mjs';
import {billingMonthBounds} from '../src/lib/finance/billing-month.ts';
const code=compile(await readFile(new URL('../src/app/api/programs/[programId]/finance/month-tuition/route.ts',import.meta.url),'utf8'));
const studentId='00000000-0000-0000-0000-000000000009',parentId='00000000-0000-0000-0000-000000000008',opId='00000000-0000-0000-0000-000000000010';
function fixture({access=true,parentPaid=false}={}){
 const calls=[],emails=[],pushes=[],records=[];
 const snapshot={source:'subscription',month:'2026-12',firstMonth:'2026-12',currentMonth:'2026-12',timeZone:'UTC',tuitionCents:2000,paidCents:2000,monthlyCents:10000,programTitle:'Al Tarteel',studentName:'Zakaria',fingerprint:'fresh',needsExactAgreement:false,invoices:[],requestId:'request',subscriptionId:'sub',customerId:'cus',accountId:'acct',termsId:'terms',previousId:null,opening:null};
 const db={auth:{getUser:async()=>({data:{user:{id:'director'}},error:null})},rpc:async(name,args)=>{calls.push([name,args]);const record={id:opId,kind:'tuition',target:'month',month:'2026-12',status:'processing',program_id:'class',student_profile_id:studentId,created_at:'2026-12-10T18:00:00Z',tuition_change:args.p_change};records.push(record);return{data:record,error:null}},from(table){calls.push(['table',table]);const filters={};return{select(){return this},eq(key,value){filters[key]=value;return this},async single(){return{data:table==='programs'?{mosque_id:'masjid'}:table==='mosques'?{slug:'assiddiq'}:table==='profiles'?{account_type:'child'}:records.find(r=>Object.entries(filters).every(([k,v])=>r[k]===v)),error:table==='program_cycle_adjustments'&&!records.some(r=>Object.entries(filters).every(([k,v])=>r[k]===v))?{message:'Not found'}:null}},async maybeSingle(){return{data:table==='enrollment_requests'?{parent_profile_id:parentId}:{id:'verified-family-link'},error:null}}}}};
 const exports={};vm.runInNewContext(code,{exports,Response,Date,Intl,Error,require:name=>{
  if(name.endsWith('/supabase/service'))return{createSupabaseServiceClient:()=>db};
  if(name.endsWith('/finance/auth'))return{requireProgramFinanceAccess:async()=>access?{ok:true}:{ok:false,status:403,error:'Finance access required'}};
  if(name.endsWith('/finance/cycle-adjustment-server'))return{readCycleAdjustments:async()=>records};
  if(name.endsWith('/finance/month-tuition'))return monthTuition;
  if(name.endsWith('/finance/billing-month'))return{billingMonthBounds};
  if(name.endsWith('/finance/month-tuition-server'))return{
   previewMonthTuition:async()=>records[0]?.status==='applied'?{...snapshot,tuitionCents:10000,paidCents:parentPaid?10000:2000,previousId:records[0].id}:snapshot,
   applyMonthTuitionChange:async(_db,record)=>{calls.push(['apply',record]);record.status='applied'},
   cancelMonthTuitionChange:async()=>{calls.push(['cancel']);return'cancelled'},
  };
  if(name.endsWith('/email/notifications'))return{sendProfileNotificationEmails:async(_db,ids,email)=>emails.push({ids,email})};
  if(name.endsWith('/push/send-push'))return{sendPushNotification:async(_db,value)=>pushes.push(value)};
  if(name.endsWith('/email/resend'))return{getTenantAppUrl:(_slug,path)=>'https://assiddiq.madrasa.ca'+path};
  if(name.endsWith('/monitoring/log-error'))return{logServerError:async()=>{}};throw Error(name);
 }});
 return{calls,emails,pushes,records,run:(body,guest=false)=>exports.POST(new Request('https://assiddiq.madrasa.ca/api/programs/class/finance/month-tuition',{method:'POST',headers:guest?{}:{authorization:'Bearer synthetic'},body:JSON.stringify({studentProfileId:studentId,...body})}),{params:Promise.resolve({programId:'class'})})};
}
test('finance permission is checked before reading private tuition or creating an invoice operation',async()=>{
 const guest=fixture();assert.equal((await guest.run({action:'preview'},true)).status,401);assert.equal(guest.calls.length,0);
 const denied=fixture({access:false});assert.equal((await denied.run({action:'preview'})).status,403);assert.equal(denied.calls.length,0);
});
test('preview returns only the display contract, not Stripe customer IDs or editable ownership',async()=>{
 const h=fixture(),response=await h.run({action:'preview'});assert.equal(response.status,200);const body=await response.json();assert.equal(body.paidCents,2000);for(const key of ['customerId','subscriptionId','accountId','requestId','invoices'])assert.equal(body[key],undefined);assert.equal(response.headers.get('cache-control'),'private, no-store');
});
test('stale previews and reductions below paid receipts cannot create operations',async()=>{
 const stale=fixture();assert.equal((await stale.run({action:'confirm',confirmed:true,month:'2026-12',fingerprint:'stale',amountCents:10000})).status,409);assert.equal(stale.records.length,0);
 const refund=fixture();assert.equal((await refund.run({action:'confirm',confirmed:true,month:'2026-12',fingerprint:'fresh',amountCents:1000})).status,409);assert.equal(refund.records.length,0);
});
test('confirmation uses server-owned billing context and sends the current parent a direct payment action',async()=>{
 const h=fixture(),response=await h.run({action:'confirm',confirmed:true,month:'2026-12',fingerprint:'fresh',amountCents:10000,customerId:'forged',invoiceId:'forged'});assert.equal(response.status,200);assert.equal(h.records[0].tuition_change.customerId,'cus');assert.equal(h.records[0].tuition_change.desiredCents,10000);
 assert.equal(h.emails.length,1);assert.deepEqual(Array.from(h.emails[0].ids),[parentId]);assert.match(h.emails[0].email.message,/\$80.00 remaining/);assert.match(h.emails[0].email.action.href,/portal\/classes\/class\/payments$/);assert.equal(h.emails[0].email.action.label,'Review and pay');assert.equal(h.emails[0].email.eventKey,'month-tuition:'+opId);
});
test('a parent who has already paid is not sent a stale request for the old unpaid amount',async()=>{
 const h=fixture({parentPaid:true});assert.equal((await h.run({action:'confirm',confirmed:true,month:'2026-12',fingerprint:'fresh',amountCents:10000})).status,200);assert.match(h.emails[0].email.subject,/settled/);assert.doesNotMatch(h.emails[0].email.message,/80.00 remaining/);assert.equal(h.emails[0].email.action.label,'View payments');
});
test('operation IDs cannot be used to resume a different student or class change',async()=>{
 const h=fixture();h.records.push({id:opId,kind:'tuition',program_id:'another-class',student_profile_id:studentId,status:'processing'});assert.equal((await h.run({action:'confirm',confirmed:true,operationId:opId})).status,409);assert.equal(h.calls.some(c=>c[0]==='apply'),false);
});

test('cancelling an unfinished adjustment requires confirmation and never applies its old amount or notifies a payment request',async()=>{
 const h=fixture();h.records.push({id:opId,kind:'tuition',program_id:'class',student_profile_id:studentId,status:'processing'});
 assert.equal((await h.run({action:'cancel',operationId:opId})).status,400);
 assert.equal(h.calls.some(c=>c[0]==='cancel'),false);
 const response=await h.run({action:'cancel',confirmed:true,operationId:opId});
 assert.equal(response.status,200);assert.equal((await response.json()).status,'cancelled');
 assert.equal(h.calls.filter(c=>c[0]==='cancel').length,1);
 assert.equal(h.calls.some(c=>c[0]==='apply'),false);assert.equal(h.emails.length,0);assert.equal(h.pushes.length,0);
 const other=fixture();other.records.push({id:opId,kind:'tuition',program_id:'class',student_profile_id:parentId,status:'processing'});
 assert.equal((await other.run({action:'cancel',confirmed:true,operationId:opId})).status,409);
 assert.equal(other.calls.some(c=>c[0]==='cancel'),false);
});
