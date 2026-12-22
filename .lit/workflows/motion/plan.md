---
id: motion-plan
name: Implement the reviewed plan
labels: [motion-study]
states: [impl]
---
## 3. Implement

Build B under `/laws:code` and `/laws:testing`. Keep automated checks off the user's screen. Try the intervention and its control in the working UI. Use the parent's normal workloads. Check what runs per input, step and draw and what stops at rest.

A new pattern needs a working use the existing design cannot express coherently. If this use would have changed the design on day one, fix it at the owner and migrate affected callers in this ticket. Apply that test to review fixes too. Return to planning if a change needs a new exception.

Use `lit workflows show motion-review` for every implementation, including prototype and tuning revisions.
