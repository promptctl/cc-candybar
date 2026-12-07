// `cndy schema` from a global install. npm links each command name into a bin
// directory far from the package, so the command runs through a link whose own
// path has no schema anywhere above it; the schema is found from the file the
// link resolves to.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const REPO_ROOT = path.resolve(__dirname, "../..");
const TSX = path.join(REPO_ROOT, "node_modules", ".bin", "tsx");
const ENTRY = path.join(REPO_ROOT, "src", "index.ts");
const SCHEMA = path.join(REPO_ROOT, "schema", "cc-candybar.schema.json");

let prefix: string;

beforeEach(() => {
  prefix = fs.mkdtempSync(path.join(os.tmpdir(), "cndy-global-"));
  fs.mkdirSync(path.join(prefix, "bin"));
});

afterEach(() => {
  fs.rmSync(prefix, { recursive: true, force: true });
});

test("cndy schema, run through a global bin link, prints the package's schema", () => {
  const cndy = path.join(prefix, "bin", "cndy");
  fs.symlinkSync(ENTRY, cndy);
  // The sandbox env carries the version stamp test/setup.ts threads through
  // NODE_OPTIONS; the default would be the worker's own, which does not.
  const r = spawnSync(TSX, [cndy, "schema"], {
    encoding: "utf8",
    input: "",
    env: process.env,
  });
  // tsx adds a deprecation line of its own; the command's failure would be here too.
  expect(r.stderr).not.toContain("schema:");
  expect(r.status).toBe(0);
  expect(r.stdout).toBe(fs.readFileSync(SCHEMA, "utf8"));
});
