# Returning students

Teachers with enrollment and application decision permissions can open a former
student's file and choose **Invite back**. Paid classes also require finance
permission. Approving a returning student's pending application opens the same
review for free classes and calendar-month tuition.

The teacher selects sections and reviews the current return month's amount and
ongoing monthly tuition. The first month defaults to full tuition and can be
changed or waived. A fully waived place still requires family confirmation.
Other paid schedules require individual review rather than automatic return.

Sending the invitation creates a fresh agreement and sends the parent/student a
direct registration link. The old enrollment stays inactive until the family
confirms or completes checkout. Sending an invitation does not charge a card.

Inactive months before the agreed return month are not billed. If completion is
delayed, the agreed return-month amount remains due alongside later months under
the existing opening-tuition rules. Teachers can revise pending terms using the
existing payment controls.

Earlier payments, attendance and unpaid balances remain attached to the student.
An active old subscription, unfinished billing adjustment or unverified history
blocks a new invitation. Existing coverage for the return month must be reviewed;
the invitation then uses $0 for that month to avoid a duplicate bill. Settle or
adjust the existing bill separately in Finances. If reviewed history changes,
cancel the pending invitation and review a fresh one.

Old checkouts cannot activate the new agreement. Late payments against historical
invoices remain assigned to the historical terms without changing the new plan.
Repeated confirmation and invitation requests are idempotent. A section is checked
for capacity before invitation; an invitation does not reserve a seat. Successful
paid checkout is not rejected after collection because capacity changed.

Deployment requires `20261218200000_return_invitations.sql` before releasing the
application changes. It adds return context and service-only transactional
operations; applying it does not invite, activate or charge any student.
