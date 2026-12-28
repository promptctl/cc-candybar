// [LAW:one-way-deps] Follow dependencies from each package independently, including
// imports that disappear from JS and helpers outside the package directory.
import { existsSync, realpathSync } from "node:fs";
import { basename, join, relative, sep } from "node:path";
import ts from "typescript";
import { readTypeProjects } from "./type-coverage.js";
import { CODE_EXTENSIONS, TEST_ROOTS } from "../import-zones.mjs";
import { projectReferences } from "./module-references.js";

function sources(dir: string) {
  return ts.sys.readDirectory(
    dir,
    CODE_EXTENSIONS.map((x) => "." + x),
    ["**/node_modules/**"],
  );
}

export function checkMotionImports(
  checkout: string,
  projects = readTypeProjects(realpathSync(checkout), []).projects,
) {
  const root = realpathSync(checkout);
  const referencesFrom = projectReferences(projects);
  const tests = TEST_ROOTS.flatMap((dir) => sources(join(root, dir)));
  const legacy = join(root, "packages/motion");
  const next = join(root, "packages/motion-v2");
  // Either source tree can be absent in an isolated build.
  check(legacy, next, "@promptctl/candymotion");
  check(next, legacy, "@promptctl/motion");

  function check(dir: string, other: string, forbidden: string) {
    if (!existsSync(dir)) return;
    const links = referencesFrom(dir);
    const visited = new Set<string>();
    function reject(chain: string[]): never {
      throw Error(
        `Motion package isolation: ${chain.join(" -> ")} reaches ${forbidden}`,
      );
    }

    // [LAW:single-enforcer] Apply the same boundary to package metadata,
    // imports, generated output and every helper reachable from a root.
    function visit(path: string, chain: string[]) {
      const file = existsSync(path) ? realpathSync(path) : path;
      if (file === other || file.startsWith(other + sep)) reject(chain);
      if (visited.has(file) || !existsSync(file)) return;
      visited.add(file);
      for (const [name, target] of links(file)) {
        const trail = [...chain, name];
        if (name === forbidden || name.startsWith(forbidden + "/"))
          reject(trail);
        if (target) visit(target, trail);
      }
    }

    visit(join(dir, "package.json"), [relative(root, dir)]);
    for (const file of sources(dir)) visit(file, [relative(root, file)]);
    for (const file of tests) {
      const path = relative(root, file);
      const owner = /[/\\](motion(?:-v2)?)(?=[./\\-]|$)/.exec(path)?.[1];
      if (owner === basename(dir)) visit(file, [path]);
    }
  }
}
