---
id: motion-deliver
name: Verify the reviewed revision and its delivery
labels: [motion-study]
states: [merge]
---
## 5. Deliver

Confirm the revision still meets `lit workflows show motion-review`. If the code changed or a check or approval is missing, return to review before proceeding.

After merge, verify the delivered behavior through the user's entry point. Leave a reproducible way to try it before closing the ticket.
