# Moving a class to one required schedule

Implementation is prepared locally. It does not enable a policy or send proposals by itself.

## Before rollout

1. Deploy the application when hosting allowance is available. Apply the reviewed `20261223063855_required_class_section_transition.sql` migration with explicit production approval. The setup screen stays disabled until its database safeguards exist.
2. The agreed Weekend School deadline is **February 1, 2027**, with **CAD $100/month** as the proposed default. Both-day attendance starts as soon as a family confirms. The director can override each price before the request is sent.
3. Open **Class settings → Schedule transition**. Choose **Both days**, the month, and the proposed monthly price. Review setup before saving.
4. Resolve any outstanding approvals on obsolete schedules through Applications. Cancel/revise the approval using the normal workflow, which closes its old checkout. Do not delete tracks, historical enrollment links, invoices, or subscriptions. Pending applications can be returned/rejected with instructions to apply for Both days.
5. Save setup. New applications, approvals, returns and checkouts must then use the required schedule. Existing one-day students remain enrolled on their current schedule and price.

## Existing students

- Open a one-day student in the transition list. Review the schedule and price; adjust the individual price if needed. There is no attendance start-month selector. Confirmation commits the student to both days immediately.
- Send the proposal. The family receives a direct email/app link to **Accept change** or **Decline**. Family acceptance is mandatory even when the price is unchanged or reduced.
- A price change uses the same subscription and a future Stripe schedule, with prorations disabled. Current tuition, old balances, receipts, and the first-of-month anchor remain intact. Unusual or unsupported payment plans require individual review; the app does not silently rewrite them.
- On confirmation, the accepted future price is safely configured and attendance moves to Both days immediately. The same subscription keeps its existing current-month price until its next first-of-month renewal. Existing workers/webhooks finalize the new price at renewal. Provider or database failures remain retryable and visible; the app does not claim attendance is active until the update is recorded.
- The list distinguishes Not sent, Awaiting response, Accepted, Declined, Review needed, Moved, and Already attending. **Needs follow-up** filters unresolved students.
- No response does not authorize a new price, change the schedule, or withdraw anyone. At the cutoff, staff follow up and explicitly end enrollment for families who will not continue. Use the established end-enrollment workflow, not a direct database status edit.
- A request remains usable until the February deadline. The confirmation page shows the exact next billing date when opened. If the calendar month changes while it is open, the parent must reload and review the new date before confirming. Once accepted, that date is fixed.
- A December confirmation starts both-day attendance immediately and the new price on January 1. A January confirmation starts both-day attendance immediately and the new price on February 1. There is no extra fee for the current month.
- A request cannot be accepted after the February deadline. Setup cannot be rewritten while live requests exist. Cancel/resolve those first if an extension is authorized.
- After attendance starts, **Cancel future price change** only cancels the scheduled price change; it does not move the student back to a one-day schedule. Staff can then use the existing End enrollment workflow if the family is leaving. Completed payments are retained.

## Family messages and help

- Family-facing wording is **Confirm your new schedule**, with the student, class, immediate attendance commitment, exact next billing date, price and teaching rationale. Email describes the next-first-of-month rule so a message opened in January does not promise an obsolete January billing date.
- Each affected child has a separate request. A persistent Inbox action badge remains until the recipient responds, even after viewing the message.
- The email contains a **Review and confirm** button. Signed-out recipients return to the same confirmation page after signing in.
- Questions about this change link to Amr at **awsolim@gmail.com / 780-655-9057**. These are public contacts explicitly supplied by the owner.
- **Profile → Help & contact** accepts questions and problem reports; route error screens also offer **Report a problem**. Reports go to `REPORT_PROBLEM_EMAIL` when configured, otherwise to the owner's email, and include the signed-in reporter, a page path without query/fragment tokens, and an optional error reference. Replies go directly to the reporter's account email.
- Development tests mock message delivery. No transition requests or test messages are sent to real families during this work.

## Rollout safeguards

- Existing sections remain active internally for historical schedules and attendance. Public/admission selectors expose the required section only.
- Database guards enforce the policy against old clients and checkout/admission races; it is not just a hidden selector.
- Existing approved offers on other schedules prevent setup until they are resolved. Capacity checks remain in force.
- Setup sends no messages and changes no student subscription. Proposals are explicitly reviewed and sent per student.
- No automatic enrollment removal, extra invoice, retroactive charge, debt waiver, or refund is part of this transition.

## Fadwa cleanup, December 22, 2026

The abandoned December tuition reduction was safely cancelled after verifying no credit or payment had completed. Her original December invoice remains open for CAD $100; her old subscription remains cancelled and enrollment remains withdrawn. A read-only return preview now succeeds. New return terms require the director's decision and family confirmation. An existing bill for the return month is handled separately, so the new invitation cannot charge that month twice.

The earlier `20261222020058_consistent_enrollment_departure.sql` migration is a separate pending production rollout requirement for the updated withdrawal/end-enrollment workflow. Do not assume deploying the frontend applies either migration.
