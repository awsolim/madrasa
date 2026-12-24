import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import {opening} from './helpers/opening-tuition.mjs';
import {billingMonth} from '../src/lib/finance/billing-month.ts';

async function compile(path){return ts.transpileModule(await readFile(new URL('../'+path,import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;}
const shellCode=await compile('src/lib/email/resend.ts');
const notificationCode=await compile('src/lib/email/notifications.ts');
const approvalCode=await compile('src/app/api/programs/[programId]/applications/[requestId]/approve/route.ts');
function fixture(profiles=[{id:'parent',email:'parent@example.test',account_type:'parent'}]){
  const sent=[],approved=[],shell={},notifications={};
  vm.runInNewContext(shellCode,{exports:shell,URL,process:{env:{NEXT_PUBLIC_APP_URL:'https://madrasa.ca'}},require:name=>{assert.equal(name,'server-only');return{};}});
  shell.sendEmail=async email=>{sent.push(email);return{ok:true,skipped:false};};
  const db={auth:{getUser:async()=>({data:{user:{id:'director'}},error:null})},from:table=>({
    select(){return this;},eq(){return this;},update(){return this;},
    in:async()=>({data:profiles,error:null}),
    maybeSingle:async()=>({data:{
      enrollment_requests:{id:'application-id',program_id:'class-id',student_profile_id:'child',parent_profile_id:'parent',status:'pending',payment_type:'monthly'},
      programs:{id:'class-id',mosque_id:'masjid',title:'Al Tarteel',is_paid:true,price_monthly_cents:10000,monthly_billing_anchor:'first_of_month'},
      profiles:{full_name:'Daughter'},mosques:{slug:'assiddiq'},
    }[table],error:null}),
    then(resolve){return Promise.resolve({error:null}).then(resolve);},
  })};
  vm.runInNewContext(notificationCode,{exports:notifications,require:name=>{
    if(name==='server-only')return{};
    if(name.endsWith('/email/resend'))return shell;
    if(name.endsWith('/notifications/preferences'))return{filterNotificationRecipients:async(_db,ids)=>ids};
    throw Error(name);
  }});
  return{sent,approved,db,shell,notifications};
}
const action={label:'Complete Registration',href:'https://assiddiq.madrasa.ca/registration/application-id'};
const email={eventKey:'approved:application-id',title:'Application approved',subject:'Application approved: Al Tarteel',message:'Complete registration for your child.',action};
test('shared notification delivery includes a real HTML button, fallback URL and plain-text action',async()=>{
  const h=fixture();await h.notifications.sendProfileNotificationEmails(h.db,['parent'],email);
  assert.equal(h.sent.length,1);
  const delivered=h.sent[0];
  assert.match(delivered.html,/href="https:\/\/assiddiq\.madrasa\.ca\/registration\/application-id"[^>]*>Complete Registration<\/a>/);
  assert.match(delivered.html,/If the button does not work/);
  assert.match(delivered.html,/border-radius:8px/);
  assert.ok(delivered.text.includes(`${action.label}: ${action.href}`));
  assert.equal(delivered.idempotencyKey,'approved:application-id:parent');
});
test('administrator actions use the administrator destination while teachers use the normal destination',async()=>{
  const h=fixture([{id:'admin',email:'admin@example.test',account_type:'admin'},{id:'teacher',email:'teacher@example.test',account_type:'teacher'}]);
  await h.notifications.sendProfileNotificationEmails(h.db,['admin','teacher'],{...email,includeAdmins:true,action:{label:'Review Request',href:'https://assiddiq.madrasa.ca/teacher/inbox'},adminAction:{label:'Review Request',href:'https://assiddiq.madrasa.ca/admin/programs/class-id/applications'}});
  assert.ok(h.sent.find(x=>x.to==='admin@example.test').text.includes('/admin/programs/class-id/applications'));
  assert.ok(h.sent.find(x=>x.to==='teacher@example.test').text.includes('/teacher/inbox'));
});
test('emails with no action do not render an empty button or undefined URL',async()=>{
  const h=fixture();await h.notifications.sendProfileNotificationEmails(h.db,['parent'],{...email,action:undefined});
  assert.match(h.sent[0].html,/Open the app to view or respond/);
  assert.doesNotMatch(h.sent[0].html,/If the button does not work|href="undefined"|Complete Registration/);
});

test('structured emails separate policy, facts and choices while escaping names and preserving the direct action',async()=>{
 const h=fixture();
 await h.notifications.sendProfileNotificationEmails(h.db,['parent'],{...email,content:[{type:'paragraph',text:'One-day attendance is ending.'},{type:'facts',items:[{label:'Student',value:'<Adam & family>'},{label:'Tuition',value:'$100/month'}]},{type:'choices',items:[{title:'Continue on both days',text:'Confirm Saturday and Sunday attendance.'},{title:'Do not continue',text:'Contact the class team to arrange withdrawal.'}]}]});
 const html=h.sent[0].html;
 assert.match(html,/<table role="presentation"/);assert.match(html,/1\. Continue on both days/);assert.match(html,/2\. Do not continue/);
 assert.match(html,/&lt;Adam &amp; family&gt;/);assert.doesNotMatch(html,/<Adam/);
 assert.ok(html.indexOf('One-day attendance is ending.')<html.indexOf('Tuition'));
 assert.match(html,/>Complete Registration<\/a>/);
});
for(const openingTuition of [null,{month:'2026-12',amountCents:10000,settlement:'due'}])test(`the paid approval route atomically saves ${openingTuition?'opening tuition':'normal tuition'} and sends its registration button`,async()=>{
  const h=fixture(),route={};
  vm.runInNewContext(approvalCode,{exports:route,Response,Date,require:name=>{
    if(name.endsWith('/programs/auth'))return{requireProgramApplicationDecisionAccess:async()=>({ok:true})};
    if(name.endsWith('/finance/audit'))return{recordFinanceAuditEvent:async()=>{}};
    if(name.endsWith('/finance/payment-terms'))return{createApprovedPaymentTerms:async(_db,input)=>{h.approved.push(input)}};
    if(name.endsWith('/finance/opening-tuition'))return opening;
    if(name.endsWith('/finance/billing-month'))return {billingMonth};
    if(name.endsWith('/finance/opening-tuition-server'))return{expireApprovalCheckout:async()=>null,assertOpeningTuitionIntake:async()=>{}};
    if(name.endsWith('/push/send-push'))return{sendPushNotification:async()=>{}};
    if(name.endsWith('/email/notifications'))return h.notifications;
    if(name.endsWith('/email/resend'))return h.shell;
    if(name.endsWith('/supabase/service'))return{createSupabaseServiceClient:()=>h.db};
    if(name.endsWith('/monitoring/log-error'))return{logServerError:async()=>{}};
    throw Error(name);
  }});
  const response=await route.POST(new Request('https://assiddiq.madrasa.ca/api/programs/class-id/applications/application-id/approve',{method:'POST',headers:{authorization:'Bearer synthetic'},body:JSON.stringify({paymentType:'monthly',priceMonthlyCents:10000,openingTuition})}),{params:Promise.resolve({programId:'class-id',requestId:'application-id'})});
  assert.equal(response.status,200);
  assert.equal(h.approved[0].decisionMode,'approval');assert.deepEqual(structuredClone(h.approved[0].openingTuition),openingTuition ?? {month:billingMonth(new Date(),'UTC'),amountCents:10000,settlement:'due'});
  assert.equal(h.sent.length,1);
  assert.equal(h.sent[0].to,'parent@example.test');
  assert.equal(h.sent[0].subject,'Application approved · Al Tarteel');
  assert.match(h.sent[0].html,/mso-hide:all;">Daughter\. Complete registration to join\./);
  assert.ok(h.sent[0].text.includes(action.href));
  assert.match(h.sent[0].html,/>Complete Registration<\/a>/);
  assert.doesNotMatch(h.sent[0].text,/portal\/classes\?tab=applications/);
});
test('inbox previews lead with the person and payment detail, not repeated branding or the event title',async()=>{
  const h=fixture();
  await h.notifications.sendProfileNotificationEmails(h.db,['parent'],{
    ...email,title:'Enrollment confirmed',subject:'Enrollment confirmed · Al Tarteel',
    message:'Malik Anas Elseify · Al Tarteel\n$50.00 paid at enrollment.',
    preview:'Malik Anas Elseify. $50.00 paid at enrollment.',
  });
  const html=h.sent[0].html;
  assert.match(html,/mso-hide:all;">Malik Anas Elseify\. \$50\.00 paid at enrollment\./);
  assert.equal((html.match(/Enrollment confirmed/g)||[]).length,1);
  assert.equal((html.match(/Madrasa/g)||[]).length,1);
  assert.doesNotMatch(html,/text-transform:uppercase|is now enrolled in your class/);
  assert.match(html,/Complete Registration<\/a>/);
  assert.ok(html.indexOf('Complete Registration</a>')<html.indexOf('Email preferences:'),'the action comes before notification settings');
});
