import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// [LAW:behavior-not-structure] Only the archive travels to the consumer.
function install(cwd) {
  const archive = execFileSync(
    "npm",
    ["pack", "--silent", "--pack-destination", cwd],
    {
      encoding: "utf8",
    },
  )
    .trim()
    .split("\n")
    .at(-1);
  assert.ok(archive);
  writeFileSync(join(cwd, "package.json"), '{"type":"module"}');
  execFileSync(
    "npm",
    [
      "install",
      "--offline",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "./" + archive,
    ],
    { cwd },
  );
  return join(cwd, "node_modules/@promptctl/candymotion");
}

function examplesFrom(pkg, cwd) {
  const readme = readFileSync(join(pkg, "README.md"), "utf8");
  const examples = [...readme.matchAll(/```ts\n([\s\S]+?)\n```/g)];
  assert.ok(examples.length);
  return examples.map(([, code], index) => {
    const file = `example-${index}.ts`;
    writeFileSync(join(cwd, file), code + "\n");
    return file;
  });
}

test("a clean consumer can load the package and use its public types", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "candymotion-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const pkg = install(cwd);
  const installed = JSON.parse(readFileSync(join(pkg, "package.json"), "utf8"));
  for (const group of [
    "dependencies",
    "optionalDependencies",
    "peerDependencies",
  ])
    assert.deepEqual(Object.keys(installed[group] ?? {}), [], group);
  execFileSync(
    process.execPath,
    ["--input-type=module", "-e", 'import "@promptctl/candymotion"'],
    { cwd },
  );
  const files = examplesFrom(pkg, cwd);
  cpSync(new URL("./consumer", import.meta.url), join(cwd, "consumer"), {
    recursive: true,
  });
  files.push(
    "consumer/partition.ts",
    "consumer/membership.ts",
    "consumer/composition.ts",
    "consumer/operations.ts",
    "consumer/dependencies.ts",
    "consumer/clock.ts",
    "consumer/advancement.ts",
    "consumer/transfers.ts",
    "consumer/observations.ts",
    "consumer/scheduling.ts",
    "consumer/inspection.ts",
    "consumer/continuation.ts",
  );
  // [LAW:one-way-deps] A headless consumer has no browser ambient types.
  execFileSync(
    "tsc",
    [
      "--strict",
      "--module",
      "NodeNext",
      "--target",
      "ES2022",
      "--lib",
      "ES2022",
      ...files,
    ],
    { cwd, stdio: "inherit" },
  );
  for (const file of files)
    execFileSync(process.execPath, [file.replace(/\.ts$/, ".js")], { cwd });
});
