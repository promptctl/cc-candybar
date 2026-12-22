---
id: motion-deliver
name: Verify the reviewed revision and its delivery
labels: [motion-study]
states: [merge]
---
## 5. Deliver

Confirm the revision still meets `lit workflows show motion-review`. Recheck affected behavior after edits and obtain any missing approval. Keep the prior review verdict and pass count. A change of revision never restarts review.

After merge, verify the delivered behavior through the user's entry point. Leave a reproducible way to try it before closing the ticket.
