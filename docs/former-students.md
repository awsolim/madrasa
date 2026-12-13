# Current and former students

Billing starts with Current students and the selected tuition month. Former
enrollments never contribute to that list or its counts, even when they owe money.
The selector carries a small amber warning when former records have debt or an
unresolved check. Its menu shows the number needing attention. Search and current
filters cannot hide that count. Refresh payments is available in the same menu.

Former students opens a separate All / In order / Overdue / Check list, including
settled records. It checks all remaining balances rather than a single month;
the header says All balances. This prevents an old unpaid invoice disappearing
when a different month is selected. Payments and student files retain dates and
history, and transactions can still be filtered by month.

Former students are excluded from active rosters, attendance selection and future
revenue projections. Their actual payments remain in revenue and transaction
history. Announcement email/push recipients are active enrollments only. Their
old invoices remain payable through the existing family Payments page.

## Director actions

- Manage payments opens Adjust month, Change payment plan, and Refund a payment.
  Former students can adjust an existing month or refund, but cannot change a
  future plan through their former enrollment.
- Send payment reminder appears only after an overdue invoice is verified.
- End enrollment replaces separate billing-only cancellation and removal in the
  ordinary student Actions menu. Waive future payments remains under Change
  payment plan for students who continue attending free.

End enrollment requires a fresh preview and explicit confirmation. It verifies
every linked Stripe subscription and known pending payment checkout. Pending
checkouts are expired, and recurring subscriptions are cancelled without a new
invoice, proration or automatic refund. Existing invoices are not forgiven.
Unresolved payment adjustments must be finished or cancelled first.

The service-only finish_student_enrollment operation checks expected record
pointers before provider writes, then commits enrollment, subscription/terms,
application notice, pending withdrawal decisions and history together. Failed or
uncertain provider/database outcomes are not reported as success. Recheck
enrollment reloads the real state before another explicit confirmation.
Enrollment permission authorizes this operation, matching withdrawal approval;
only staff with finance permission see the balance in its preview.

The migration also restricts summary projections to active enrollments without
excluding former students' historical cash receipts. It does not repair or alter
existing students. Jad's arrangement and Fadwa's unpaid invoice remain decisions
for staff; this release does not silently waive or collect them.

Apply 20261213064832_end_enrollment_atomically.sql before deploying the application,
with explicit production approval. Test with synthetic records only.
