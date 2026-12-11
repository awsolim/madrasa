# First-month tuition at approval

For new calendar-month approvals, the teacher sets the recurring monthly tuition
and the first month's tuition. The first month defaults to the application month;
its fee defaults to the full recurring price. The teacher can change the month,
enter a reduced amount, or enter $0 to waive that month. There is no automatic
daily proration for these new approvals. Existing approvals without an exact
agreement retain their original checkout-based calculation until staff changes it.

Approval establishes the amount owed; checkout collects it. Later months through
checkout add the monthly price unless individually adjusted. December $100
approved, registration completed in January → December $100 + January $100 in one
checkout, renewing February 1. Waiving December removes only December's charge.

The parent reviews the month breakdown and total before opening Stripe. A stale
preview is rejected. Checkout expires before the calendar month changes, and
repeated requests share an operation and Stripe idempotency keys. Approval edits
expire unpaid sessions and compare the expected terms/quote before saving. An
already-completed or uncertain checkout blocks an approval change.

The recurring item starts on the next first. When it remains at least 48 hours
after the entire Checkout validity window, a trial defers only that item; exact
tuition items are still collected now. Near month-end, the next-first anchor uses
a product-scoped 100% once-only discount on the automatic recurring proration.
Separate tuition items have different products and are charged in full. A $0
near-end opening collection needs neither proration nor a discount. This avoids
both the trial minimum and the anchor's maximum first-period limit on day 1
before the scheduled 9 am collection. Renewals receive no introductory discount.
See Stripe's [billing-cycle guide](https://docs.stripe.com/payments/checkout/billing-cycle?ui=full-page)
and [coupon rules](https://docs.stripe.com/billing/subscriptions/coupons).
Before returning a payment link, the server checks Stripe's actual session total
against the approved quote. A mismatch expires the session. Completion checks the
saved session, quote, metadata and total again before granting enrollment.

Paid/waived/external first-month decisions do not complete registration. Only the
normal verified completion workflow grants enrollment. Stripe invoice metadata
allocates the initial collection to its tuition months; external/waived months
are not counted as Stripe cash. Fixed-length programs include catch-up months in
their month count and do not gain extra renewals.

## Adjust month

From a student's billing entry or an approved application, finance-authorized
staff can choose a month and set its total tuition. The compact preview shows
verified payments and the remaining balance. An explicit confirmation is required.

- Before enrollment: unpaid Checkout is expired, then the agreement is updated
  atomically. Other months and the recurring price stay unchanged. Converting a
  legacy approval fixes the current month; it does not invent earlier tuition.
- After enrollment: increasing a $20 paid month to $100 creates a single $80
  manual invoice attached to the existing subscription. It never auto-charges a
  saved card. The parent receives an authenticated link to the existing Payments
  page, where the exact invoice can be paid.
- Reductions issue only pre-payment credits against verified unpaid balances.
  Stripe must accept zero refund, account-credit and external-credit allocations,
  so a concurrent payment cannot cause an accidental post-payment refund/credit.
- Reducing below money already paid requires separate refund review. Partial
  refunds, disputes, mixed-period bills, truncated histories and overlapping
  subscriptions fail closed for individual review. Tiny new online charges below
  CAD $0.50 are not created.
- A leased operation serializes payment exceptions per student. Provider object
  metadata and invoice/credit-note lookups recover uncertain outcomes beyond
  Stripe's idempotency window. Pending changes cannot produce an all-clear label.
- Unfinished work can be rechecked or explicitly cancelled. Only the request
  created by that operation can be voided/deleted; completed credits remain in
  history. Completed changes are revised through another month adjustment.

Payment requests and credits belong to their tuition month even when paid later.
Existing payment links reflect reduced/settled invoice balances. Notifications
use a fresh balance and a current verified family contact. Superseded notifications
are skipped. No adjustment changes enrollment, the recurring price or renewal date.
Actor, reason, timestamps and the original decision are retained in the existing
finance history.

Initial exact agreements require review if prior Madrasa billing exists, to avoid
duplicate tuition. More than 12 elapsed intake months or registration after a
fixed billing period ends also requires review.

## Deployment

1. Obtain explicit approval to apply the two migrations, in order:
   `20261211025101_registration_opening_tuition.sql`, then
   `20261211043517_month_tuition_adjustments.sql`.
2. Apply them before deploying the application. They extend existing payment terms
   and cycle-adjustment records with nullable JSON fields and service-only atomic
   operations. Existing enrollment, payment and subscription rows are not rewritten.
3. Verify full, reduced and waived first months, delayed registration, a top-up
   request, an unpaid-month credit, and cancellation/recovery in the separate test
   environment. Do not create real charges or change existing students as a test.

Local checks include PostgreSQL approval/quote/cancellation transactions and
permissions, Stripe request contracts, invoice coverage, month-specific billing,
parent/teacher UI behavior, typecheck, lint against the existing baseline, and the
production build. No live Stripe charge or production record was changed in
these checks.
