import { docSnippetContract } from "../helpers/doc-snippet-contract";

docSnippetContract({
  path: "docs/interaction-authoring.md",
  floors: { pass: 4, fail: 10, stub: 0, file: 1, render: 1, launch: 0, start: 0 },
});
