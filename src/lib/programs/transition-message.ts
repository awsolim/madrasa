import type { EmailContentBlock } from "@/lib/email/resend";

export function transitionReplyBy(acceptBefore: string, timeZone: string) {
  // The cutoff is midnight at the start of the transition month. Say the last
  // day families can respond, rather than printing an ambiguous midnight time.
  return new Intl.DateTimeFormat("en-CA", { month: "long", day: "numeric", year: "numeric", timeZone }).format(new Date(Date.parse(acceptBefore) - 1));
}

export function transitionPolicyIntroduction(programTitle: string, acceptBefore?: string, timeZone = "UTC") {
  const deadline = acceptBefore ? new Intl.DateTimeFormat("en-CA", { dateStyle: "long", timeZone }).format(new Date(acceptBefore)) : null;
  return `${deadline ? `From ${deadline}, ${programTitle}` : programTitle} will require Saturday and Sunday attendance. One-day-a-week attendance will no longer be offered. This gives students more consistent learning time and helps the teaching team support steady progress across the class.`;
}

export const transitionContinueExplanation = "Confirm attendance on both Saturday and Sunday. The new schedule begins as soon as you confirm.";
export const transitionDeclineExplanation = "Let the class team know you will not continue. Please contact them to confirm your final class and arrange withdrawal and cancellation of future billing.";

export function transitionEmailNotice(input: {
  studentName: string; programTitle: string; toNames: string[]; amountCents: number; paymentType: string;
  acceptBefore: string; timeZone: string;
  contact: { email: string; phone: string; phoneLabel: string };
}) {
  const tuition = new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" }).format(input.amountCents / 100);
  const price = `${tuition}${input.paymentType === "monthly" ? "/month" : input.paymentType === "annual" ? "/year" : ""}`;
  const replyBy = transitionReplyBy(input.acceptBefore, input.timeZone);
  const introduction = transitionPolicyIntroduction(input.programTitle, input.acceptBefore, input.timeZone);
  const timing = "If you continue, the new tuition starts on the first of the month after you confirm. Your current-month tuition stays unchanged, and confirming does not charge you now. Any existing unpaid bills remain due.";
  const content: EmailContentBlock[] = [
    { type: "paragraph", text: "Assalamu alaikum," },
    { type: "paragraph", text: introduction },
    { type: "facts", items: [
      { label: "Student", value: input.studentName },
      { label: "New schedule", value: input.toNames.join(", ") },
      { label: "Proposed tuition", value: price },
      { label: "Please respond by", value: replyBy },
    ] },
    { type: "choices", items: [
      { title: "Continue on both days", text: transitionContinueExplanation },
      { title: "Do not continue", text: transitionDeclineExplanation },
    ] },
    { type: "paragraph", text: timing },
    { type: "paragraph", text: "Use the button below to review the details and choose an option." },
    { type: "contact", ...input.contact },
  ];
  return {
    title: "One-day attendance is ending",
    subject: `Attendance update · ${input.studentName} · ${input.programTitle}`,
    preview: `Please choose whether ${input.studentName} will continue on both days. Respond by ${replyBy}.`,
    content,
    message: `Assalamu alaikum,\n\n${introduction}\n\nStudent: ${input.studentName}\nNew schedule: ${input.toNames.join(", ")}\nProposed tuition: ${price}\nPlease respond by: ${replyBy}\n\n1. Continue on both days\n${transitionContinueExplanation}\n\n2. Do not continue\n${transitionDeclineExplanation}\n\n${timing}\n\nUse the link below to review the details and choose an option.\n\nQuestions: ${input.contact.email} · ${input.contact.phoneLabel}.`,
    pushTitle: `Attendance update · ${input.programTitle}`,
    pushBody: `${input.studentName}: choose both days at ${price}, or let the class team know you won’t continue. Reply by ${replyBy}.`,
  };
}
