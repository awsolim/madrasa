import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { deliverPaymentReminder } from '../src/lib/finance/deliver-payment-reminder.ts';
import { reminderCooldown } from '../src/lib/finance/payment-reminder.ts';
const code=ts.transpileModule(await readFile(new URL('../src/lib/finance/enrollment-reminder.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
function fixture({active=false,completed=false,checkoutComplete=false,waived=false,emailEnabled=true,cooldown=false,subStatus='checkout_started',failStripe=false,requestProgram='class'}={}){
  const sent=[],claims=[];
  let finished=false;
  const request={id:'request',student_profile_id:'child',parent_profile_id:'parent',status:'approved',admission_completed_at:completed?'2026-12-01':null,payment_bypassed:waived,payment_type:'monthly'};
  const db={from(table){let filters={};const q={select(){return q},eq(k,v){filters[k]=v;return q},update(){return q},maybeSingle:async()=>{
    let data=null;
    if(table==='enrollment_requests')data=filters.program_id===requestProgram?{...request,admission_completed_at:finished?'2026-12-01':request.admission_completed_at}:null;
    if(table==='enrollments')data=active?{id:'enrolled'}:null;
    if(table==='program_subscriptions')data={status:subStatus,stripe_checkout_session_id:'cs_own'};
    if(table==='profiles')data=filters.id==='child'?{full_name:'Child Name'}:{id:'parent',full_name:'Parent Name',email:'parent@example.test',account_type:'parent'};
    if(table==='mosques')data={slug:'assiddiq'};
    if(table==='notification_delivery_preferences')data={email_enabled:emailEnabled};
    if(table==='enrollment_completion_reminders')data=cooldown?{attempted_at:new Date().toISOString(),sent_at:new Date().toISOString(),status:'sent'}:null;
    return{data};
  },then(yes,no){return Promise.resolve({error:null}).then(yes,no)}};return q},rpc:async(name,args)=>{claims.push(args);return{data:'attempt'}}};
  const exports={};vm.runInNewContext(code,{exports,Date,Error,require:name=>{
    if(name==='server-only')return{};
    if(name==='node:crypto')return{createHash};
    if(name.endsWith('/stripe/server'))return{shouldUseStripeConnect:()=>false,getStripe:()=>({checkout:{sessions:{retrieve:async()=>{if(failStripe)throw Error('Stripe timeout');return{status:checkoutComplete?'complete':'open'}}}}})};
    if(name==='./payment-reminder')return{reminderCooldown};
    if(name==='./deliver-payment-reminder')return{deliverPaymentReminder};
    if(name==='./audit')return{recordFinanceAuditEvent:async()=>{}};
    if(name.endsWith('/email/resend'))return{getTenantAppUrl:(slug,path)=>`https://${slug}.madrasa.ca/${path}`,escapeHtml:v=>v,renderEmailShell:v=>JSON.stringify(v),notificationPreferenceInstructionsHtml:'',notificationPreferenceInstructionsText:'',sendEmail:async payload=>{sent.push(payload);return{skipped:false}}};
    throw Error(name);
  }});
  const program={id:'class',title:'Al Tarteel',mosque_id:'mosque'};
  return{sent,claims,finish:()=>{finished=true},preview:()=>exports.previewEnrollmentReminders(db,program,['request']),send:p=>exports.sendEnrollmentReminder(db,program,p,'staff',p.fingerprint)};
}
test('enrollment reminder is addressed to the parent and explains the full registration flow',async()=>{
  const h=fixture();const [entry]=await h.preview();const p=entry.preview;
  assert.equal(p.kind,'enrollment');assert.equal(p.recipientId,'parent');assert.equal(p.email,'parent@example.test');assert.equal(entry.url,'https://assiddiq.madrasa.ca/registration/request');
  assert.match(p.message,/Approval alone does not complete registration/);assert.match(p.message,/Approved, but not enrolled yet/);assert.match(p.message,/Start Subscription/);
  assert.ok(p.message.startsWith('Child Name · Al Tarteel\n'));
  assert.equal(p.subject,'Complete enrollment · Al Tarteel');
  assert.equal(await h.send(p),'sent');assert.equal(h.sent.length,1);assert.equal(h.sent[0].to,'parent@example.test');assert.doesNotMatch(h.sent[0].text,/invoice\.stripe\.com/);
  assert.equal(JSON.parse(h.sent[0].html).action.label,'Complete enrollment');
  assert.equal(JSON.parse(h.sent[0].html).action.href,entry.url);
  assert.match(h.sent[0].text,/Complete enrollment: https:\/\/assiddiq.madrasa.ca\/registration\/request/);
});
test('completed admission, active enrollment, active subscription, waived and foreign-class requests are excluded',async()=>{
  for(const options of [{completed:true},{active:true},{subStatus:'active'},{waived:true},{requestProgram:'other-class'},{checkoutComplete:true}])assert.equal((await fixture(options).preview()).length,0);
});
test('unverified Stripe completion fails closed rather than urging another checkout',async()=>{
  await assert.rejects(fixture({failStripe:true}).preview(),/Stripe timeout/);
});
test('cooldown and email opt-out remain visible and cannot send',async()=>{
  for(const options of [{cooldown:true},{emailEnabled:false}]){const h=fixture(options);const [entry]=await h.preview();assert.equal(entry.preview.eligible,false);assert.ok(entry.preview.unavailableReason);assert.equal(await h.send(entry.preview),'skipped');assert.equal(h.sent.length,0)}
});
test('enrollment finished between preview and send is skipped',async()=>{
  const h=fixture();const [entry]=await h.preview();h.finish();assert.equal(await h.send(entry.preview),'skipped');assert.equal(h.sent.length,0);
});
