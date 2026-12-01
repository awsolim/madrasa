export function paymentFailureAdvice(error?: { message?: string; code?: string; decline_code?: string } | null) {
  if (error?.decline_code === "insufficient_funds") return "Your bank or payment provider reported insufficient funds. Make funds available or use another payment method.";
  if (/connection.*Link account.*closed/i.test(error?.message || "")) return "The saved Link connection no longer works. Please replace your saved payment method.";
  return "Your payment could not be completed. Check the payment method or contact your bank/payment provider.";
}
