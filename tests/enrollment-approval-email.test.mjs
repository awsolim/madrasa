import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
const source=ts.createSourceFile('enrollment.ts',await readFile(new URL('../src/lib/email/enrollment.ts',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true);
const names=['sendEnrollmentReviewedEmail','sendEnrollmentSubmittedEmails','renderShell','registrationConfirmationUrl','portalInboxUrl','teacherInboxUrl','profileName'];
const code=ts.transpileModule(source.statements.filter(node=>ts.isFunctionDeclaration(node)&&names.includes(node.name?.text)).map(node=>node.getText(source)).join('\n'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const shell={};
vm.runInNewContext(ts.transpileModule(await readFile(new URL('../src/lib/email/resend.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports:shell,require:()=>({})});
function fixture({status='approved',completed=false,paid=true,bypassed=false}={}){
 const sent=[],staff=[],pushes=[],exports={};
 const context={request:{id:'application',student_profile_id:'student',parent_profile_id:'parent',status,admission_completed_at:completed?'2026-12-01':null,payment_bypassed:bypassed},program:{id:'class',title:'Quran Class',is_paid:paid},mosque:{slug:'assiddiq'},student:{id:'student',full_name:'Example Student'},parent:{id:'parent',full_name:'Parent Name',email:'parent@example.test'}};
 vm.runInNewContext(code,{exports,Error,loadEnrollmentEmailContexts:async()=>[context],createSupabaseServiceClient:()=>({rpc:async()=>({data:true})}),filterNotificationRecipients:async()=>['parent'],getProgramApplicationReviewerProfileIds:async()=>['teacher'],sendPushNotification:async(_db,payload)=>pushes.push(payload),sendProfileNotificationEmails:async(_db,_ids,payload)=>{staff.push(payload);return{sent:1,skipped:0};},getTenantAppUrl:(slug,path)=>`https://${slug}.madrasa.ca${path}`,escapeHtml:shell.escapeHtml,renderEmailShell:shell.renderEmailShell,notificationPreferenceInstructionsHtml:'',notificationPreferenceInstructionsText:'',sendEmail:async message=>{sent.push(message);return{skipped:false};}});
 return{sent,staff,pushes,run:()=>exports.sendEnrollmentReviewedEmail('application','teacher'),submitted:(user='parent')=>exports.sendEnrollmentSubmittedEmails(['application'],user)};
}
test('approval email explains unfinished enrollment and links directly to the exact registration',async()=>{
 const h=fixture();await h.run();const email=h.sent[0];
 assert.equal(email.to,'parent@example.test');assert.match(email.text,/Complete registration to join/);
 assert.match(email.text,/account used to apply/);
 assert.match(email.text,/even if nothing is due today/);
 assert.equal(email.subject,'Application approved · Quran Class');
 assert.match(email.text,/^Example Student · Quran Class/);
 assert.match(email.html,/href="https:\/\/assiddiq\.madrasa\.ca\/registration\/application"/);
 assert.match(email.html,/>Complete Registration<\/a>/);
});
test('new application confirmations put the class in the subject and the applicant first in preview, with a direct application link',async()=>{
 const h=fixture({status:'pending'});await h.submitted();
 assert.equal(h.sent[0].subject,'Application received · Quran Class');
 assert.match(h.sent[0].html,/mso-hide:all;">Example Student\. Awaiting/);
 assert.match(h.sent[0].text,/^Example Student · Quran Class/);
 assert.match(h.sent[0].html,/portal\/classes\?tab=applications&amp;requestId=application/);
 assert.equal(h.staff[0].subject,'New application · Quran Class');
 assert.equal(h.staff[0].preview,'Example Student. Submitted by Parent Name.');
 assert.match(h.staff[0].action.href,/teacher\/classes\/class\/applications\?requestId=application/);
});
test('application confirmations are not generated for a different family',async()=>{
 const h=fixture({status:'pending'});await h.submitted('unrelated');assert.equal(h.sent.length,0);assert.equal(h.staff.length,0);
});
test('free and waived enrollment emails do not imply that a paid subscription is required',async()=>{
 for(const options of [{paid:false},{bypassed:true}]){
  const h=fixture(options);await h.run();assert.match(h.sent[0].text,/Complete registration to join/);
  assert.doesNotMatch(h.sent[0].text,/subscription|Stripe checkout|payment required/i);
 }
});
test('completed or rejected applications do not ask the payer to register again',async()=>{
 for(const options of [{completed:true},{status:'rejected'}]){
  const h=fixture(options);await h.run();assert.match(h.sent[0].html,/>View application<\/a>/);
  assert.doesNotMatch(h.sent[0].text,/Complete registration to join/);
 }
});
