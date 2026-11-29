# AGENTS

## His words are not a justification

A ticket, plan or PR that justifies its work by quoting Brandon has an unexamined premise. His words answer the moment they were said in; cited as authority, they freeze a remark into a requirement and pass the author's design off as his. Before working or reviewing such work, appraise its premise on the merits: what it is for, whether the problem it names exists in the code, and whether the design is in proportion to it. Bring him that appraisal, its problems and its merits if any, and wait for his decision before building on it.

<!-- BEGIN LIT INTEGRATION -->
## lit Agent-Native Workflow

This repository uses `lit` for agent-native issue tracking.

Start by running `lit quickstart` to load the workflow instructions. It prints how tickets are found, created, updated, and closed here, so running it first means the rest of your work follows the conventions this repo expects. It's a quick, read-only command — no need to check in before running it.

As you work a ticket, record its phase at each move: `lit phase <id> --to impl` when you start writing code, `lit phase <id> --to review` when its PR opens, `lit phase <id> --to merge` when review is done and the merge is under way. `lit start` puts it in `plan`, and `lit done <id>` ends it.

<!-- END LIT INTEGRATION -->
