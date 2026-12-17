// [LAW:one-source-of-truth] The docs teach by example: the interaction
// authoring reference (docs/interaction-authoring.md) shows an AGENT author
// canonical configs that must load and mistakes paired with the loader's ACTUAL
// error text; the segment authoring reference (docs/segment-authoring.md)
// does the same for a data-backed segment — a peer script, a shell source,
// dotted reads, a ramp; the README shows a human the merge model with one
// config. Every such snippet rots silently if untested — a drifted example
// teaches the next reader a stale spelling (the README's example once used a
// deleted `layout:` sugar for a release cycle, brandon-docs-3vl), and a
// drifted error quote teaches it to expect text the loader no longer prints.
// This contract extracts every annotated snippet from the doc it is handed and
// draws it through the loader and renderer and compares their actual diagnostics.
//
// [LAW:one-type-per-behavior] One snippet contract, N docs: a doc is one
// call carrying only what differs — its path and the floor each snippet family
// must clear, which guards the extractor against a format drift that matches
// nothing and lets the suite pass vacuously.
//
// A doc is a test file of its own because a test file runs in one worker, so
// docs sharing a file run as long as their sum. [LAW:dataflow-not-control-flow]
// A family's cases come from a loop, which makes none for a family the doc has
// no fence of, where `test.each` over an empty table makes one failing case.
//
// Snippet contract (stated in each doc's header comment):
//   ```json5 check:pass  — a complete config; must draw without warnings
//   ```json5 check:fail  — a complete config; must produce a diagnostic, and the
//                          IMMEDIATELY FOLLOWING fenced block, tagged `error`,
//                          must quote a substring of the actual fatal message.
//   ```render            — the bar the IMMEDIATELY PRECEDING check:pass config
//                          renders, compared as plain text (docs cannot hold escape bytes).
//                          Trailing spaces and edge blank lines are normalised
//                          on both sides; every other character is exact.
//   ```sh stub:<name>    — an executable the doc's `shell` snippets may run:
//                          its body is written verbatim as `<name>` onto a PATH
//                          prefix before any snippet runs, so a `shell` source
//                          in a doc depends on the doc, never on the CI box's
//                          tools (brandon-custom-segments-g5z.3).
//   ```json5 file:<path>  — a file a snippet reads (a plugin definition, its
//   ```json file:<path>     data): written verbatim at <path> in the snippet
//                          directory before any snippet runs, so a config
//                          snippet lists it by that relative path
//                          (brandon-plugins-ktag.8fv).
//   ```json5 launch      — an agent definition's launch facts: its
//                          `sessionVariables` and its `launch`, each the
//                          shape AgentDefinition gives it (feeder authoring).
//   ```sh launch:start   — the line the IMMEDIATELY PRECEDING launch starts
//                          its agent with in /p, with the added directory
//                          /lib, under the data directory /h.
// Every ```json5 block must carry one of the two annotations — an unannotated
// config snippet is an untested claim, which this suite rejects.

import fs from "node:fs";
import { HOST, hostOf } from "../../scripts/lib/host";
import { worldOf } from "./host";
import type { World } from "../../src/host";
import os from "node:os";
import path from "node:path";
import { renderConfig } from "./config-fixture";
import { textOf } from "../../src/render/frame";
import JSON5 from "json5";
import { shellCommandLine } from "../../src/agent-command";
import { startCommandOf } from "../../src/agents/launch";
import type { LaunchableAgent } from "../../src/agents/types";

const ROOT = path.join(__dirname, "../..");

// [LAW:parse-dont-validate] A fence's info string is parsed ONCE, here, into
// the family it belongs to; every test below switches on `kind`, never on the
// raw string. `other` is every fence the contract does not govern (a bare
// ``` block, a ```ts example) — a real member, so the parse is total.
type Snippet =
  | { readonly kind: "pass" }
  | { readonly kind: "fail" }
  | { readonly kind: "error" }
  | { readonly kind: "render" }
  | { readonly kind: "stub"; readonly name: string }
  | { readonly kind: "file"; readonly path: string }
  | { readonly kind: "launch" }
  | { readonly kind: "start" }
  | { readonly kind: "other" };

// A stub's name is a bare executable name: what `command: "budget-status"`
// spells, and nothing a shell would interpret.
const STUB_INFO = /^sh stub:([a-z][a-z0-9-]*)$/;
// A file's path is relative and stays inside the snippet directory.
const FILE_INFO = /^json5? file:([a-z0-9_-]+(?:\/[a-z0-9_-]+)*\.json5?)$/;

function parseInfo(info: string): Snippet {
  if (info === "json5 check:pass") return { kind: "pass" };
  if (info === "json5 check:fail") return { kind: "fail" };
  if (info === "error") return { kind: "error" };
  if (info === "render") return { kind: "render" };
  if (info === "json5 launch") return { kind: "launch" };
  if (info === "sh launch:start") return { kind: "start" };
  const stub = STUB_INFO.exec(info);
  if (stub !== null) return { kind: "stub", name: stub[1]! };
  const file = FILE_INFO.exec(info);
  if (file !== null) return { kind: "file", path: file[1]! };
  return { kind: "other" };
}

// The floors a doc's families must clear. Zero is a real floor (the README
// has no fail snippets and no stubs), not an absence.
type Family = Exclude<Snippet["kind"], "error" | "other">;
const FAMILIES = [
  "pass",
  "fail",
  "stub",
  "file",
  "render",
  "launch",
  "start",
] as const satisfies readonly Family[];

interface Doc {
  readonly path: string;
  readonly floors: Readonly<Record<Family, number>>;
}

interface Fence {
  readonly doc: string;
  readonly info: string;
  readonly snippet: Snippet;
  readonly body: string;
  readonly line: number;
}

// One pass over a doc: every fenced block, in document order, with its info
// string and 1-based opening line (for failure messages that point at the doc).
function extractFences(doc: string): Fence[] {
  const lines = fs.readFileSync(path.join(ROOT, doc), "utf8").split("\n");
  const fences: Fence[] = [];
  let open: { info: string; line: number; body: string[] } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.startsWith("```")) {
      if (open === null) {
        open = { info: line.slice(3).trim(), line: i + 1, body: [] };
      } else {
        fences.push({
          doc,
          info: open.info,
          snippet: parseInfo(open.info),
          body: open.body.join("\n"),
          line: open.line,
        });
        open = null;
      }
      continue;
    }
    if (open !== null) open.body.push(line);
  }
  // An unclosed fence means the doc itself is malformed — surface it rather
  // than silently dropping the tail.
  expect(open).toBeNull();
  return fences;
}

const ofKind =
  (kind: Snippet["kind"]) =>
  (f: Fence): boolean =>
    f.snippet.kind === kind;

// A launch fence's facts, each checked against the shape AgentDefinition
// gives it, so a doc cannot teach a launch the real type would reject.
function launchDefinitionOf(f: Fence): LaunchableAgent {
  const def = JSON5.parse<Record<string, Record<string, unknown> | undefined>>(
    f.body,
  );
  const vars = def.sessionVariables;
  const launch = def.launch;
  const words = (v: unknown): boolean =>
    Array.isArray(v) && v.every((w) => typeof w === "string");
  const nameOrNull = (v: unknown): boolean =>
    v === null || typeof v === "string";
  const birthShaped = (v: unknown): boolean => {
    const birth = v as Record<string, unknown> | undefined;
    return (
      (birth?.by === "candybar" &&
        words(birth.idArgs) &&
        typeof birth.idPattern === "string" &&
        birth.relaunch === null) ||
      (birth?.by === "process" && typeof birth.prefix === "string")
    );
  };
  const wrong = Object.entries({
    sessionVariables:
      nameOrNull(vars?.sessionId) &&
      nameOrNull(vars?.projectDir) &&
      nameOrNull(vars?.dataDir),
    "launch.program": typeof launch?.program === "string",
    "launch.env":
      Array.isArray(launch?.env) &&
      launch.env.every((pair) => words(pair) && pair.length === 2),
    "launch.startArgs": words(launch?.startArgs),
    "launch.resumeArgs":
      launch?.resumeArgs === null || words(launch?.resumeArgs),
    "launch.addDirFlag": nameOrNull(launch?.addDirFlag),
    "launch.birth": birthShaped(launch?.birth),
  }).flatMap(([field, ok]) => (ok ? [] : [field]));
  if (wrong.length > 0)
    throw new Error(
      `${f.doc} line ${f.line}: not the shape a definition gives: ${wrong.join(", ")}`,
    );
  return def as unknown as LaunchableAgent;
}

// [LAW:one-source-of-truth] The doc shows the bar and the test reads the bar
// from the render — so the two cannot drift, and a bundled-default change that
// moves a glyph fails here instead of teaching the next author a bar that no
// longer exists. Trailing whitespace and edge blank lines are normalised (a
// markdown file will not preserve them faithfully); the leading padding spaces
// of each row are NOT, because they are the bar.
function previewText(s: string): string {
  return s.replace(/[ \t]+$/gm, "").replace(/^\n+|\n+$/g, "");
}

export function docSnippetContract(doc: Doc): void {
  const fences = extractFences(doc.path);

  // [LAW:one-source-of-truth] One bin directory serves the doc, so a stub
  // name is one executable: the doc spelling the same name twice with
  // different bodies would leave whichever was written last on PATH, and a
  // snippet reading the other's shape would fail pointing at the wrong fence.
  // [LAW:no-silent-failure] A duplicate throws as the test file loads, before
  // any stub is written.
  const stubs = new Map<string, Fence>();
  for (const f of fences) {
    if (f.snippet.kind !== "stub") continue;
    const prior = stubs.get(f.snippet.name);
    if (prior !== undefined) {
      throw new Error(
        `stub "${f.snippet.name}" is declared twice: ${prior.doc} line ${prior.line} and ${f.doc} line ${f.line}`,
      );
    }
    stubs.set(f.snippet.name, f);
  }

  let dir: string;
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-doc-snippets-"));
  });
  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // renderConfig's collision scan reads the cwd/XDG candidate paths; the world
  // below pins XDG so a developer's real ~/.config/cc-candybar can never leak a
  // warning into a pass-snippet assertion.
  let world: World;

  // [LAW:effects-at-boundaries] The stubs reach a `shell` source through the
  // one seam it already has: the reader spawns `/bin/sh -c <command>` with the
  // variables its run names, PATH among them, at their values in the
  // environment of the world built below, after the PATH write, so a PATH
  // prefix set here is the whole mechanism — no test-only hook in the source
  // pipeline.
  const SAVED_PATH = process.env.PATH;
  beforeAll(() => {
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    for (const [name, f] of stubs) {
      fs.writeFileSync(path.join(bin, name), f.body, { mode: 0o755 });
    }
    process.env.PATH = `${bin}${path.delimiter}${SAVED_PATH ?? ""}`;
    // Built after the PATH write so the stubs reach the launcher's children.
    world = worldOf(hostOf({ ...HOST.env, XDG_CONFIG_HOME: path.join(dir, "xdg-empty") }));
    for (const f of fences) {
      if (f.snippet.kind !== "file") continue;
      const target = path.join(dir, f.snippet.path);
      // [LAW:no-silent-failure] One path, one body: a second fence at the same
      // path would leave whichever was written last for every snippet to read.
      if (fs.existsSync(target)) {
        throw new Error(`file "${f.snippet.path}" is declared twice (${f.doc} line ${f.line})`);
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, f.body);
    }
  });
  afterAll(() => {
    if (SAVED_PATH === undefined) delete process.env.PATH;
    else process.env.PATH = SAVED_PATH;
  });

  function checkSnippet(f: Fence): ReturnType<typeof renderConfig> {
    const p = path.join(dir, `${path.basename(f.doc)}-L${f.line}.json5`);
    fs.writeFileSync(p, f.body);
    return renderConfig(world, p, dir);
  }

  const passSnippets = fences.filter(ofKind("pass"));
  // A fail snippet's quoted error is the fence that follows it.
  const failSnippets = fences
    .map((f, i) => ({ f, next: fences[i + 1] }))
    .filter(({ f }) => f.snippet.kind === "fail");

  // A render fence previews the config ABOVE it, so the pairing runs backwards:
  // a pass snippet owes no preview, but a preview owes its config.
  const renderSnippets = fences
    .map((f, i) => ({ f, config: fences[i - 1] }))
    .filter(({ f }) => f.snippet.kind === "render");

  // A start fence shows the line the launch ABOVE it starts its agent with,
  // paired backwards like a render fence.
  const startSnippets = fences
    .map((f, i) => ({ f, launch: fences[i - 1] }))
    .filter(({ f }) => f.snippet.kind === "start");

  describe("doc snippet contract", () => {
    // Guard the extractor: a format drift that matches nothing must fail loudly,
    // not let the whole suite pass vacuously.
    test(`${doc.path} contains the expected snippet families`, () => {
      const short = FAMILIES.map((family) => ({
        family,
        count: fences.filter(ofKind(family)).length,
        floor: doc.floors[family],
      })).filter(({ count, floor }) => count < floor);
      expect(short).toEqual([]);
    });

    test("every json5 fence is annotated check:pass or check:fail, every sh stub: fence names its executable", () => {
      const unannotated = fences.filter(
        (f) =>
          (f.info.startsWith("json5") || f.info.startsWith("sh stub")) &&
          f.snippet.kind === "other",
      );
      expect(
        unannotated.map((f) => `${f.doc} line ${f.line}: \`\`\`${f.info}`),
      ).toEqual([]);
    });

    for (const f of passSnippets) {
      test(`pass snippet at ${f.doc} line ${f.line} renders without warnings`, async () => {
        const outcome = await checkSnippet(f);
        if (outcome.kind !== "clean") {
          throw new Error(
            `${f.doc} line ${f.line}: expected clean, got ${outcome.kind}: ${
              "message" in outcome ? outcome.message : ""
            }`,
          );
        }
        expect(outcome.warnings).toEqual([]);
        expect(textOf(outcome.rendered).length).toBeGreaterThan(0);
      });
    }

    for (const { f, config } of renderSnippets) {
      test(`render fence at ${f.doc} line ${f.line} shows what its config actually renders`, async () => {
        if (config === undefined || config.snippet.kind !== "pass") {
          throw new Error(
            `${f.doc} line ${f.line}: a \`\`\`render block must come immediately after the \`\`\`json5 check:pass config it previews`,
          );
        }
        const outcome = await checkSnippet(config);
        if (outcome.kind !== "clean") {
          throw new Error(
            `${config.doc} line ${config.line}: expected clean, got ${outcome.kind}: ${
              "message" in outcome ? outcome.message : ""
            }`,
          );
        }
        // Compare what a reader sees at the documented width.
        expect(previewText(textOf(outcome.rendered))).toBe(
          previewText(f.body),
        );
      });
    }

    for (const { f, launch } of startSnippets) {
      test(`start fence at ${f.doc} line ${f.line} shows the line its launch starts the agent with`, () => {
        if (launch === undefined || launch.snippet.kind !== "launch") {
          throw new Error(
            `${f.doc} line ${f.line}: a \`\`\`sh launch:start block must come immediately after the \`\`\`json5 launch it starts`,
          );
        }
        const agent = launchDefinitionOf(launch);
        expect(
          shellCommandLine(
            startCommandOf(
              agent,
              { projectDir: "/p", addedDirs: ["/lib"] },
              "/h",
            ),
          ),
        ).toBe(f.body);
      });
    }

    for (const { f, next } of failSnippets) {
      test(`fail snippet at ${f.doc} line ${f.line} is fatal and prints its quoted error`, async () => {
        // The block immediately after a check:fail snippet is its quoted error —
        // the doc's contract, enforced here so a snippet can never drift away
        // from its quote.
        if (next === undefined || next.snippet.kind !== "error") {
          throw new Error(
            `${f.doc} line ${f.line}: a check:fail snippet must be immediately followed by an \`\`\`error block quoting the real message`,
          );
        }
        const quoted = next.body.trim();
        expect(quoted.length).toBeGreaterThan(0);
        const outcome = await checkSnippet(f);
        if (outcome.kind !== "fatal") {
          throw new Error(
            `${f.doc} line ${f.line}: expected fatal, got ${outcome.kind}`,
          );
        }
        if (!outcome.message.includes(quoted)) {
          throw new Error(
            `${f.doc} line ${next.line}: quoted error text does not match the render diagnostic.\n` +
              `quoted:\n${quoted}\n\nactual diagnostic:\n${outcome.message}`,
          );
        }
      });
    }
  });
}
