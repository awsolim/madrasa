# Reviewed schedule changes

**Change schedule** in the student file keeps the existing enrollment and
subscription. The director selects sections, reviews tuition and chooses when
the change starts. Existing family switch requests open this same review.

- Schedule-only changes can start immediately or at a chosen date/time.
- Changes to a standard monthly or annual recurring price start at renewal.
  The current month's invoices, debts and refunds are left unchanged.
- An increase requires acceptance from the linked parent or adult student.
  Until acceptance, the current schedule and billing remain in place. Declining
  or ignoring a proposal changes nothing. An expired proposal needs a fresh
  teacher review; it cannot silently backdate a change.
- Free, waived, manually paid and one-time paid places can change sections while
  keeping their payment arrangement. Their price field is locked. Externally
  configured discounts, multiple phase changes, taxes or multi-item billing need
  individual review rather than being flattened into a new plan.
- Fixed-duration subscriptions retain their original end date. No new
  subscription or checkout is created by this workflow, and no immediate
  invoice or automatic current-month proration is generated.

Families get a direct email link and an inbox item. Acceptance remains action
required even after the message is opened. Teachers can inspect, cancel a future
proposal, or recheck an operation needing review. “View as user” uses the same
family screens with a read-only, scoped transport.

The switch-request table holds the durable proposal and operation state. A
service-only worker resumes provider operations using stable idempotency keys
and a lease, including after the browser closes. The existing minute maintenance
job handles due changes and notifications; current Stripe subscription events
also prompt reconciliation. Late events read the current Stripe state before
updating local agreements. Invoice snapshots keep earlier payments attached to
the old agreement even when the Stripe subscription ID stays the same.

Accepted future changes hold section capacity. Unaccepted offers do not; space
is checked again at acceptance. Hosted checkouts reserve capacity before provider
creation, and the hold expires conservatively after the normal checkout window.
Completed payments still awaiting asynchronous confirmation retain their hold
until success or failure. Shared database checks prevent another enrollment from
taking an already reserved place. Conflicting future billing, enrollment-ending,
or class-rule changes require resolving the pending schedule change first.

## Deployment

Apply `20261218200000_return_invitations.sql`, then
`20261219200000_reviewed_schedule_changes.sql`, followed by
`20261220055954_reviewed_schedule_change_permissions.sql`, before releasing the application.
The latter adds proposal fields, capacity reservations and service-only operations.
It replaces subscription-agreement uniqueness with uniqueness among current
agreements, preserving historical agreements for the same continuing subscription.
Existing pending hosted checkouts receive a conservative 26-hour capacity hold.
Neither migration changes a Stripe subscription, charges a card, changes a
student's selected schedule, or reactivates an enrollment.

The existing production minute maintenance function must remain enabled. Stripe
delivery should include `customer.subscription.updated`,
`customer.subscription.deleted`, `checkout.session.completed`,
`checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`
and `checkout.session.expired`, alongside the existing invoice events. New code
handles the latter two to release failed/expired holds promptly; the normal hold
deadline remains the fallback for expired sessions.

A read-only production check on December 19, 2026 found the existing live
endpoint enabled for Checkout completion, subscription updates/deletion and
invoice paid/failed events. Before release, also enable the three Checkout events
`checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`
and `checkout.session.expired`. This subscription change does not create a charge
or change any customer's subscription.

The user authorized these production changes, and the migrations and three
webhook event additions have now been applied and verified. Verification found
75 enrollments, 77 subscriptions, 168 payments and 75 section links both before
and after; no invitations or schedule proposals were created. The permission
follow-up fixes advisor findings on the new internal trigger helpers. Rechecking
the advisors found no findings for the new workflow functions. Application code
still requires its normal commit/push and deployment before the new UI is live.

Validation uses local PostgreSQL fixtures and mocked Stripe responses. No live
student or live charge is used for automated testing.

The focused regression run passed 170 tests, and the production build/typecheck
passed. Focused lint checks passed for the new workflow and supporting modules.
The shared student/teacher inbox files retain four pre-existing lint errors,
confirmed against their committed versions; this change does not add those errors.
