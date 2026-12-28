import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// [LAW:behavior-not-structure] Only the archive travels to the consumer.
test("a clean consumer can load the package and use its public types", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "candymotion-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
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
  const pkg = join(cwd, "node_modules/@promptctl/candymotion");
  const installed = JSON.parse(readFileSync(join(pkg, "package.json"), "utf8"));
  for (const group of [
    "dependencies",
    "optionalDependencies",
    "peerDependencies",
  ])
    assert.deepEqual(Object.keys(installed[group] ?? {}), [], group);
  const readme = readFileSync(join(pkg, "README.md"), "utf8");
  const examples = [...readme.matchAll(/```ts\n([\s\S]+?)\n```/g)];
  assert.ok(examples.length);
  const files = examples.map(([, code], index) => {
    const file = `example-${index}.ts`;
    writeFileSync(join(cwd, file), code + "\n");
    return file;
  });
  execFileSync(
    "tsc",
    ["--strict", "--module", "NodeNext", "--target", "ES2022", ...files],
    { cwd, stdio: "inherit" },
  );
  for (const file of files)
    execFileSync(process.execPath, [file.replace(/\.ts$/, ".js")], { cwd });
  execFileSync(
    process.execPath,
    ["--input-type=module", "-e", 'import "@promptctl/candymotion"'],
    { cwd },
  );
});
