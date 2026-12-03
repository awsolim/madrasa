import "server-only";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/types";
import { getStripe, shouldUseStripeConnect } from "@/lib/stripe/server";
import { reminderCooldown, type PaymentReminder } from "./payment-reminder";
import { deliverPaymentReminder } from "./deliver-payment-reminder";
import { recordFinanceAuditEvent } from "./audit";
import { escapeHtml, getTenantAppUrl, renderEmailShell, sendEmail, notificationPreferenceInstructionsHtml, notificationPreferenceInstructionsText } from "@/lib/email/resend";
type DB=SupabaseClient<Database>;
type Program={id:string;title:string;mosque_id:string};

export async function stillAwaitingEnrollment(db:DB,programId:string,requestId:string,deadline=Date.now()+25_000) {
  if(Date.now()>=deadline)throw new Error("Enrollment verification timed out. Try again.");
  const result=await db.from("enrollment_requests").select("id,student_profile_id,parent_profile_id,status,admission_completed_at,payment_bypassed,payment_type").eq("program_id",programId).eq("id",requestId).maybeSingle();
  if(result.error)throw result.error;
  const r=result.data;
  if(!r || r.status!=="approved" || r.admission_completed_at || r.payment_bypassed || !["monthly","annual","one_time","pay_in_full"].includes(r.payment_type || ""))return null;
  const [enrolled,subscription]=await Promise.all([
    db.from("enrollments").select("id").eq("program_id",programId).eq("student_profile_id",r.student_profile_id).eq("status","active").maybeSingle(),
    db.from("program_subscriptions").select("status,stripe_checkout_session_id,stripe_account_id,stripe_subscription_id,enrollment_request_id").eq("program_id",programId).eq("student_profile_id",r.student_profile_id).maybeSingle(),
  ]);
  if(enrolled.error || subscription.error)throw new Error("Enrollment could not be verified.");
  if(enrolled.data)return null;
  const sub=subscription.data;
  if(sub && !["checkout_started","incomplete","incomplete_expired","canceled","cancelled"].includes(sub.status.toLowerCase()))return null;
  if(sub?.stripe_checkout_session_id && (!sub.enrollment_request_id || sub.enrollment_request_id===r.id)){
    if(shouldUseStripeConnect() && !sub.stripe_account_id)throw new Error("Missing billing account.");
    if(Date.now()>=deadline)throw new Error("Enrollment verification timed out. Try again.");
    const options={...(shouldUseStripeConnect()?{stripeAccount:sub.stripe_account_id!}:{}),timeout:Math.min(5000,deadline-Date.now()),maxNetworkRetries:0};
    const checkout=await getStripe().checkout.sessions.retrieve(sub.stripe_checkout_session_id,{},options);
    if(checkout.status==="complete")return null; // Can be waiting for a webhook or delayed payment.
  }
  return r;
}

export async function previewEnrollmentReminders(db:DB,program:Program,requestIds:string[],customMessage?:string,deadline=Date.now()+25_000) {
  const entries:Array<{preview:PaymentReminder;url:string}>=[];
  if(!requestIds.length)return entries;
  const mosque=await db.from("mosques").select("slug").eq("id",program.mosque_id).maybeSingle();
  if(mosque.error || !mosque.data?.slug)throw new Error("The masjid's enrollment link could not be loaded.");
  const slug=mosque.data.slug;
  const queue=[...new Set(requestIds)];let cursor=0;
  await Promise.all(Array.from({length:Math.min(4,queue.length)},async()=>{while(cursor<queue.length){
    const requestId=queue[cursor++];
    const request=await stillAwaitingEnrollment(db,program.id,requestId,deadline);
    if(!request)continue;
    const payerId=request.parent_profile_id || request.student_profile_id;
    const [student,payer,preference,log]=await Promise.all([
      db.from("profiles").select("full_name").eq("id",request.student_profile_id).maybeSingle(),
      db.from("profiles").select("id,full_name,email,account_type").eq("id",payerId).maybeSingle(),
      db.from("notification_delivery_preferences").select("email_enabled").eq("profile_id",payerId).eq("category","applications").maybeSingle(),
      db.from("enrollment_completion_reminders").select("attempted_at,sent_at,status").eq("request_id",requestId).maybeSingle(),
    ]);
    if(student.error || payer.error || preference.error || log.error)throw new Error("Enrollment reminder details are unavailable. Check the reminder migration and try again.");
    const recipient=payer.data;
    const nextEligibleAt=reminderCooldown(log.data?.attempted_at ?? null);
    const unavailableReason=nextEligibleAt ? log.data?.status==="sent" ? "Enrollment reminder sent. Available again after 24 hours." : "A reminder was attempted. Check delivery before trying again after 24 hours."
      : !recipient?.email || recipient.account_type==="child" ? "No verified adult recipient email."
      : preference.data?.email_enabled===false ? "Recipient has turned off application emails." : null;
    const studentName=student.data?.full_name || "Student";
    const subject=`Complete enrollment: ${program.title}`;
    const url=getTenantAppUrl(slug,`registration/${encodeURIComponent(requestId)}`);
    const message=customMessage || `${studentName}’s application to ${program.title} has been approved, but enrollment is not complete. Applying and receiving approval alone do not start the subscription or complete registration.\n\nPlease open Madrasa → Classes → Applications, select ${studentName}’s approved application, and choose Complete Registration. ${["monthly","annual"].includes(request.payment_type || "")?"Continue through Start Subscription and finish the Stripe setup.":"Finish the Stripe payment screen."} Review the amount and first payment date shown before confirming.\n\nPlease complete this promptly. If the student has already been attending, contact the class director so attendance and payment arrangements can be checked.`;
    const fingerprint=createHash("sha256").update(JSON.stringify([requestId,request.student_profile_id,recipient?.id,recipient?.email,subject,message,url])).digest("hex");
    entries.push({url,preview:{kind:"enrollment",requestId,enrollmentUrl:url,invoiceId:`enrollment:${requestId}`,studentId:request.student_profile_id,studentName,
      recipientId:recipient?.id ?? null,recipientName:recipient?.full_name || "Recipient",email:recipient?.email || null,
      amountCents:0,currency:"cad",periodStart:"",periodEnd:"",dueAt:"",subject,message,fingerprint,eligible:!unavailableReason,unavailableReason,
      attemptedAt:log.data?.attempted_at ?? null,sentAt:log.data?.sent_at ?? null,nextEligibleAt}});
  }}));
  return entries.sort((a,b)=>a.preview.studentName.localeCompare(b.preview.studentName));
}

export async function sendEnrollmentReminder(db:DB,program:Program,p:PaymentReminder,actorId:string,fingerprint:string) {
  if(p.kind!=="enrollment" || !p.requestId || !p.enrollmentUrl)throw new Error("Invalid enrollment reminder.");
  return deliverPaymentReminder(p,fingerprint,{
    claim:async()=>{const r=await db.rpc("claim_enrollment_completion_reminder",{p_request_id:p.requestId!,p_recipient_id:p.recipientId!,p_actor_id:actorId});if(r.error)throw r.error;return r.data},
    stillUnpaid:async()=>{const fresh=await stillAwaitingEnrollment(db,program.id,p.requestId!);return Boolean(fresh && fresh.student_profile_id===p.studentId && (fresh.parent_profile_id || fresh.student_profile_id)===p.recipientId)},
    send:attempt=>sendEmail({to:p.email!,subject:p.subject,html:renderEmailShell({title:"Complete your enrollment",eyebrow:program.title,body:`<p style="white-space:pre-line">${escapeHtml(p.message)}</p><p>Sign in with the account used to apply if asked. You will return to this application.</p>${notificationPreferenceInstructionsHtml}`,action:{label:"Complete enrollment",href:p.enrollmentUrl!}}),text:`${p.message}\n\nComplete enrollment: ${p.enrollmentUrl}\nSign in with the account used to apply if asked. You will return to this application.\n\n${notificationPreferenceInstructionsText}`,idempotencyKey:`enrollment-completion:${attempt}`,timeoutMs:8000}),
    record:async(attempt,sent)=>{
      const r=await db.from("enrollment_completion_reminders").update({status:sent?"sent":"failed",sent_at:sent?new Date().toISOString():null}).eq("request_id",p.requestId!).eq("attempt_id",attempt);
      if(r.error)throw r.error;
      await recordFinanceAuditEvent(db,{programId:program.id,studentProfileId:p.studentId,actorProfileId:actorId,eventType:"application_payment_reminder_sent",summary:sent?"An enrollment-completion reminder was emailed to the applicant or parent.":"An enrollment-completion reminder was attempted; delivery was not confirmed.",metadata:{enrollmentRequestId:p.requestId!,sent:sent?1:0,attemptId:attempt}});
    },
  });
}
