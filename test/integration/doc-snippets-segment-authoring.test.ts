import { docSnippetContract } from "../helpers/doc-snippet-contract";

docSnippetContract({
  path: "docs/segment-authoring.md",
  floors: { pass: 7, fail: 9, stub: 1, file: 2, render: 1, launch: 0, start: 0 },
});
