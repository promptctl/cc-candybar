// `cc-candybar <subcommand>` (src/index.ts SUBCOMMANDS): a positional argument
// names a handler, and one naming none is refused rather than read as a
// statusline render; the render takes flags only.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const REPO_ROOT = path.resolve(__dirname, "../..");
const TSX = path.join(REPO_ROOT, "node_modules", ".bin", "tsx");
const ENTRY = path.join(REPO_ROOT, "src", "index.ts");

const runAt = (entry: string, args: readonly string[]) =>
  // The sandbox env carries the version stamp test/setup.ts threads through
  // NODE_OPTIONS; the default would be the worker's own, which does not.
  spawnSync(TSX, [entry, ...args], {
    encoding: "utf8",
    input: "",
    env: process.env,
  });
const run = (args: readonly string[]) => runAt(ENTRY, args);

test.each(["nope", "check", "lint"])(
  "unknown subcommand %s is refused with exit 2",
  (name) => {
    const r = run([name]);
    expect(r.status).toBe(2);
    expect(r.stderr).toBe(
      `cc-candybar: unknown subcommand "${name}" — see --help\n`,
    );
  },
);

test("an unknown subcommand is refused before --help, so the help it would print never hides the mistake", () => {
  // `follow` is the native client's (rust-client/src/main.rs NATIVE_SUBCOMMANDS):
  // under the Node shim it names nothing here.
  const r = run(["follow", "--help"]);
  expect(r.status).toBe(2);
  expect(r.stdout).toBe("");
  expect(r.stderr).toMatch(/unknown subcommand "follow"/);
});

test("a known subcommand reaches its handler", () => {
  const r = run(["frames"]);
  expect(r.status).toBe(2);
  expect(r.stderr).toMatch(/--lane needs one of/);
});

test("a flags-only invocation is still the statusline render", () => {
  // Empty stdin: the render path's own failure, never the subcommand refusal.
  const r = run(["--config", "/nonexistent.json5"]);
  expect(r.stderr).not.toMatch(/unknown subcommand/);
  expect(r.stderr).toMatch(/^cc-candybar statusline: /m);
});

// A global install links `cc-candybar` and `cndy` into a bin directory far from
// the package, so the command's own path has no package above it.
test("cndy schema, run through a global bin link, prints the package's schema", () => {
  const prefix = fs.mkdtempSync(path.join(os.tmpdir(), "cndy-global-"));
  try {
    const cndy = path.join(prefix, "cndy");
    fs.symlinkSync(ENTRY, cndy);
    const r = runAt(cndy, ["schema"]);
    // tsx adds a deprecation line of its own; the command's failure would be here too.
    expect(r.stderr).not.toContain("schema:");
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(
      fs.readFileSync(
        path.join(REPO_ROOT, "schema", "cc-candybar.schema.json"),
        "utf8",
      ),
    );
  } finally {
    fs.rmSync(prefix, { recursive: true, force: true });
  }
});
