import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

// [LAW:behavior-not-structure] Only the archive travels to the consumer.
function install(cwd, packageDir) {
  const archive = execFileSync(
    "npm",
    ["pack", "--silent", "--pack-destination", cwd, packageDir],
    {
      encoding: "utf8",
    },
  )
    .trim()
    .split("\n")
    .at(-1);
  assert.ok(archive);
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
  const tree = JSON.parse(
    execFileSync("npm", ["query", "*", "--offline"], { cwd, encoding: "utf8" }),
  );
  assert.ok(!tree.some(({ name }) => name === "@promptctl/motion"));
  return tree;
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
  writeFileSync(join(cwd, "package.json"), '{"type":"module"}');
  install(cwd, ".");
  const pkg = join(cwd, "node_modules/@promptctl/candymotion");
  const files = examplesFrom(pkg, cwd);
  writeFileSync(
    join(cwd, "position.ts"),
    `
    import "@promptctl/candymotion";
    import type { Operation } from "@promptctl/candymotion";
    export const horizontal: Operation<{x:number}, number> = position => position.x;
    if (horizontal({x:3}) !== 3) throw Error("position");
  `,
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
      "position.ts",
      ...files,
    ],
    { cwd, stdio: "inherit" },
  );
  for (const file of files)
    execFileSync(process.execPath, [file.replace(/\.ts$/, ".js")], { cwd });
  execFileSync(process.execPath, ["position.js"], { cwd });

  // [LAW:one-way-deps] Only the independent application selects a solver.
  const fork = new URL(
    "../",
    import.meta.resolve("@promptctl/rapier2d-compat"),
  );
  const tree = install(cwd, fileURLToPath(fork));
  const release = tree.find(
    ({ name }) => name === "@promptctl/rapier2d-compat",
  );
  assert.equal(
    release?.version,
    JSON.parse(readFileSync("package.json", "utf8")).devDependencies[
      "@promptctl/rapier2d-compat"
    ],
  );
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import { horizontal } from "./position.js";
    import * as rapier from "@promptctl/rapier2d-compat";
    await rapier.init();
    const world = new rapier.World({ x: 0, y: 0 });
    try {
      world.timestep = 0.25;
      const moving = world.createRigidBody(rapier.RigidBodyDesc.dynamic().setLinvel(3, 0));
      const fixed = world.createRigidBody(rapier.RigidBodyDesc.fixed());
      world.step();
      if (horizontal(moving.translation()) !== 0.75 || horizontal(fixed.translation()) !== 0)
        throw Error("position after step");
    } finally {
      world.free();
    }
  `,
    ],
    { cwd, stdio: "inherit" },
  );
});
