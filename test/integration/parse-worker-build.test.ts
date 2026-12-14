// The parse worker's bundled code: what a built daemon's worker evaluates.
// It carries the line parse and no module of the host, and it parses as the
// parse does in place.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { workerParserPort } from "../../src/daemon/parse-worker";
import { parseLines } from "../../src/utils/transcript-window";
import { mainChain } from "../helpers/transcript-records";
import { atTestEnd } from "../helpers/test-end";

import { CLAUDE_TRANSCRIPT_FORMAT } from "../../src/utils/transcript-line";
const builder = pathToFileURL(
  path.resolve("scripts/lib/parse-worker-bundle.ts"),
).href;

// The bundle of the worker under `root`, built as the build's plugin builds it.
function bundle(root: string) {
  return spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      `import { bundleParseWorker } from ${JSON.stringify(builder)};
       const { code } = await bundleParseWorker(process.argv[1]);
       process.stdout.write(code);`,
      root,
    ],
    { encoding: "utf8" },
  );
}

test("the worker's bundle refuses a builtin beyond its port", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "parse-worker-imports-"));
  try {
    fs.mkdirSync(path.join(root, "src"));
    fs.writeFileSync(
      path.join(root, "src/transcript-parse-worker.ts"),
      'import { readFileSync } from "node:fs";\nexport const read = readFileSync;\n',
    );
    const built = bundle(root);
    expect(built.status).toBe(1);
    expect(built.stderr).toContain("The parse worker imports node:fs");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the worker's bundled code parses a window as parseLines does", async () => {
  const built = bundle(process.cwd());
  expect(built.status).toBe(0);
  const parser = workerParserPort({ script: built.stdout, heapMb: 64 })({
    log: () => {},
  });
  atTestEnd("the parse worker", () => parser.close());
  const at = new Date("2026-12-07T10:00:00.000Z");
  const records = mainChain;
  const text =
    records.user({ at, content: "go" }) +
    "{oops\n" +
    records.assistant({
      at,
      id: "m-1",
      requestId: "r-1",
      model: "claude-opus-5-5",
      usage: { input_tokens: 3, output_tokens: 5 },
      stopReason: "end_turn",
      content: [{ type: "text", text: "done ✓" }],
    });
  const bytes = () => new TextEncoder().encode(text).buffer;
  expect(await parser.parse(bytes(), CLAUDE_TRANSCRIPT_FORMAT)).toEqual({
    kind: "ok",
    value: parseLines(new Uint8Array(bytes()), CLAUDE_TRANSCRIPT_FORMAT),
  });
});
