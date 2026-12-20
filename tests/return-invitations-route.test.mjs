import test from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import vm from 'node:vm';import {compile,opening} from './helpers/opening-tuition.mjs';
const code=compile(await readFile(new URL('../src/app/api/programs/[programId]/students/[studentId]/invite-back/route.ts',import.meta.url),'utf8'));
const op='00000000-0000-0000-0000-000000000011';
function fixture({access=true,coverage=[],existing=false}={}){
 const calls=[],emails=[],pushes=[];const p={id:'class',mosque_id:'masjid',is_paid:true,is_ongoing:true,monthly_billing_anchor:'first_of_month'};
 const preview={fingerprint:'fresh',enrollmentId:'enrollment',requestId:'request',expectedTermsId:'old',studentName:'Child',parentId:'parent',month:'2026-12',timeZone:'UTC',monthlyCents:10000,isPaid:true,supportedMonthly:true,tracks:[],coverage,balanceCents:5000,context:{priorTermsIds:['old'],priorSubscriptionIds:['old_sub']},program:p,enrollmentRequest:{id:'request',payment_terms_id:'old'}};
 const terms={id:op,enrollment_request_id:'request',parent_profile_id:'parent',status:'payment_required',returning_enrollment_id:'enrollment'};
 const db={auth:{getUser:async()=>({data:{user:{id:'director'}}})},from:table=>({select(){return this},eq(){return this},async single(){return{data:table==='programs'?p:table==='mosques'?{slug:'demo'}:{payment_terms_id:op},error:null}},async maybeSingle(){return{data:existing?terms:null,error:null}}})};
 const exports={};vm.runInNewContext(code,{exports,Response,Date,Set,Error,require:n=>{
  if(n==='node:crypto')return{randomUUID:()=>op};if(n.endsWith('/supabase/service'))return{createSupabaseServiceClient:()=>db};if(n.endsWith('/programs/auth'))return{requireProgramEnrollmentAccess:async()=>access?{ok:true}:{ok:false,status:403,error:'Denied'},requireProgramApplicationDecisionAccess:async()=>({ok:true})};if(n.endsWith('/finance/auth'))return{requireProgramFinanceAccess:async()=>({ok:true})};if(n.endsWith('/re-enrollment-server'))return{returnInvitationPreview:async()=>{calls.push(['preview']);return preview}};if(n.endsWith('/finance/payment-terms'))return{createApprovedPaymentTerms:async(_db,input)=>{calls.push(['create',input]);return terms}};if(n.endsWith('/opening-tuition'))return opening;if(n.endsWith('/email/notifications'))return{sendProfileNotificationEmails:async(_db,ids,message)=>emails.push({ids,message})};if(n.endsWith('/email/resend'))return{getTenantAppUrl:(slug,path)=>'https://'+slug+'.madrasa.ca'+path};if(n.endsWith('/push/send-push'))return{sendPushNotification:async(_db,payload)=>pushes.push(payload)};if(n.endsWith('/monitoring/log-error'))return{logServerError:async()=>{}};throw Error(n);
 }});
 return{calls,emails,pushes,run:(body={},guest=false)=>exports.POST(new Request('https://app/api/invite-back',{method:'POST',headers:guest?{}:{authorization:'Bearer test'},body:JSON.stringify({action:'confirm',confirmed:true,operationId:op,fingerprint:'fresh',trackIds:[],monthlyCents:10000,firstMonthCents:10000,...body})}),{params:Promise.resolve({programId:'class',studentId:'child'})})};
}
test('unauthorized callers cannot inspect history or send invitations',async()=>{for(const [h,guest] of [[fixture(),true],[fixture({access:false}),false]]){assert.ok([401,403].includes((await h.run({},guest)).status));assert.equal(h.calls.length,0);assert.equal(h.emails.length,0)}});
test('stale previews cannot create return terms or notify the family',async()=>{const h=fixture();assert.equal((await h.run({fingerprint:'stale'})).status,409);assert.equal(h.calls.some(c=>c[0]==='create'),false);assert.equal(h.emails.length,0)});
test('overlapping prior coverage requires explicit review before another amount is agreed',async()=>{const h=fixture({coverage:[{id:'earlier'}]});assert.equal((await h.run()).status,409);assert.equal(h.calls.some(c=>c[0]==='create'),false)});

test('acknowledging earlier coverage cannot create a second charge for the same return month',async()=>{
 const h=fixture({coverage:[{id:'earlier'}]});assert.equal((await h.run({coverageReviewed:true,firstMonthCents:10000})).status,409);assert.equal(h.calls.some(c=>c[0]==='create'),false);
 assert.equal((await h.run({coverageReviewed:true,firstMonthCents:0})).status,200);
 const input=h.calls.find(c=>c[0]==='create')[1];assert.equal(input.openingTuition.amountCents,0);assert.equal(input.openingTuition.settlement,'waiver');
});
test('the return agreement starts in the return month, preserves old debt, and sends the parent a direct confirmation link',async()=>{
 const h=fixture();assert.equal((await h.run({firstMonthCents:4000})).status,200);
 const input=h.calls.find(c=>c[0]==='create')[1];assert.equal(input.openingTuition.month,'2026-12');assert.equal(input.openingTuition.amountCents,4000);assert.equal(input.returnInvitation.context.balanceCents,5000);assert.equal(input.returnInvitation.context.month,'2026-12');assert.deepEqual(Array.from(h.emails[0].ids),['parent']);assert.equal(h.emails[0].message.action.href,'https://demo.madrasa.ca/registration/request');
 assert.ok(input.returnInvitation,'must use the atomic return operation, not a direct enrollment update');
});
test('a retry with the same invitation ID reuses the agreement rather than creating another',async()=>{const h=fixture({existing:true});assert.equal((await h.run()).status,200);assert.equal(h.calls.length,0);assert.equal(h.emails.length,1)});
