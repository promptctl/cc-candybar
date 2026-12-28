Keep verification read-only. Check `lit workflows` for warnings and inspect
the resolved definition with `lit workflows show <id>`.

Use `lit workflows dry-run` to preview cases that should and should not
trigger the workflow. Supply the relevant event, labels and state changes.

Read the resolved instructions without their names or headings. Find the
sentence that directs the agent to perform the primary work on its target.
Fail verification if the agent could follow every instruction and still
skip that work, or if the workflow invokes `/goal` itself.

For repeated work, trace two items without headings. Read the primary
instruction alone. Fail if one goal could finish A and start B. Check that
every required step runs for A before B starts, then again for B before
completion. Count identical steps separately. A failed step must prevent
advancement.

Check that each instruction stands alone and has a clear completion test.
Report missing, conflicting, misordered or unintentionally repeated
instructions. Leave fixes to Manage.
