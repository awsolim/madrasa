# Single-cycle payment exceptions

This is a staff-only exception to normal subscription collection. It does not replace ongoing tuition terms.

## Staff workflow

- Open the student's file → Actions → **Adjust one payment**.
- Select the exact unpaid invoice or the next eligible monthly payment.
- Choose **Waive this payment**, or **Record e-transfer / external payment** for an issued invoice. External payments require confirmed receipt of the full balance and the date received.
- Enter a reason/reference, review the month and amount, then confirm separately.
- The monthly billing list uses **Waived** or **Paid externally** after Stripe confirms settlement. Other unpaid bills remain outstanding. Scheduled future waivers are also visible in the student's payment check.

For an approved monthly applicant, Applications → applicant → Actions → **Waive opening month only**. This waives the opening calendar month, not future tuition. The family must still finish Checkout and save a payment method. No enrollment is granted by the staff action alone. Old open Checkout attempts are expired. The exception expires with its calendar month; it does not follow an applicant indefinitely.

The existing **waive future tuition** control is a different action and remains separate. Partial discounts and refunds are not part of this feature.

## Stripe behavior and recovery

- Unpaid invoice waiver: full pre-payment credit note; no refund is created.
- External receipt: mark the existing invoice paid out of band; verify its paid PaymentRecord, not merely an active subscription.
- Next payment: a 100% coupon with `duration: once`, attached only to that subscription. No billing-anchor, price, or cancellation change. This first version requires a plain monthly first-of-month invoice, without an existing discount, tax, credits, pending plan change, or subscription schedule.
- Opening waiver: the normal subscription Checkout defers the opening charge to the next first. Ongoing approved tuition remains unchanged. Opening entries record the approved monthly rate, rather than claiming that rate was the exact prorated amount forgiven.
- A service-only ledger reserves each target once, leases concurrent work, and provides stable Stripe idempotency keys. Provider uncertainty remains pending. Staff can reopen and **Recheck pending change** after the lease expires. Recovery verifies actual credit notes, external PaymentRecords, or the consumed coupon invoice before claiming completion.
- The existing signed `invoice.paid` webhook reconciles consumed next-payment discounts. No additional Stripe event subscription is required. If a coupon is consumed outside its intended period, the record requires review rather than marking the intended month waived.
- Class-wide billing reads load exceptions once per class. Normal online and external receipts retain their invoice evidence; a waiver is not recorded as cash income.

## Deployment and verification

Apply `supabase/migrations/20261203015123_single_cycle_payment_adjustments.sql` before using this feature, then deploy the code. The migration enables RLS and gives browser roles no table or RPC access. All API access requires the existing program-finance permission.

No production data is changed by building or running the local tests. Unit, API, UI-handler, and PGlite tests use fictional records. `scripts/test-cycle-adjustments.mjs` rejects live Stripe keys and creates disposable sandbox customers/subscriptions. It verifies credit-note waivers, out-of-band receipts, a zero-charge cycle, and restoration of full tuition in the following cycle; it cleans up its sandbox fixtures.
