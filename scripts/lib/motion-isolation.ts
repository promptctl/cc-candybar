// [LAW:one-way-deps] Follow dependencies from each package independently, including
// imports that disappear from JS and helpers outside the package directory.
import { existsSync, realpathSync } from "node:fs";
import { basename, join, relative, sep } from "node:path";
import ts from "typescript";
import { readTypeConfig, readTypeProjects } from "./type-coverage.js";
import { CODE_EXTENSIONS, TEST_ROOTS, isCodeFile } from "../import-zones.mjs";
import {
  imports,
  packageReferences,
  type Reference,
  typeReference,
} from "./module-references.js";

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
  const tests = TEST_ROOTS.flatMap((dir) => sources(join(root, dir)));
  const legacy = join(root, "packages/motion");
  const next = join(root, "packages/motion-v2");
  check(legacy, next, "@promptctl/candymotion");
  check(next, legacy, "@promptctl/motion");

  function check(dir: string, other: string, forbidden: string) {
    if (!existsSync(dir)) return;
    function reject(chain: string[]): never {
      throw Error(
        `Motion package isolation: ${chain.join(" -> ")} reaches ${forbidden}`,
      );
    }
    function canonical(path: string, chain: string[]) {
      const file = existsSync(path) ? realpathSync(path) : path;
      if (file === other || file.startsWith(other + sep)) reject(chain);
      return file;
    }

    // [LAW:locality-or-seam] Each project's aliases apply all the way down
    // the graph, including helpers outside its declared root files.
    function walk(
      options: ts.CompilerOptions,
      files: Iterable<string>,
      config?: string,
    ) {
      const visited = new Set<string>();
      function follow([name, path, execute]: Reference, chain: string[]) {
        const trail = [...chain, name];
        if (name === forbidden || name.startsWith(forbidden + "/"))
          reject(trail);
        if (path) visit(path, trail, execute);
      }
      function visit(path: string, chain: string[], execute = false) {
        const file = canonical(path, chain);
        const key = (execute ? "runtime:" : "types:") + file;
        if (visited.has(key) || !existsSync(file)) return;
        visited.add(key);
        const links =
          basename(file) === "package.json"
            ? packageReferences(file, file === join(dir, "package.json"))
            : isCodeFile(file)
              ? imports(file, options, execute)
              : [];
        for (const link of links) follow(link, chain);
      }
      if (config) {
        const chain = [relative(root, config)];
        for (const name of options.types ?? []) {
          follow([name], chain);
          follow(typeReference(config, name, options), chain);
        }
      }
      for (const file of files) visit(file, [relative(root, file)], true);
    }

    const configs = new Set<string>();
    function build(path: string, extra: Iterable<string> = []) {
      const config = canonical(path, [relative(root, path)]);
      if (configs.has(config)) return;
      configs.add(config);
      const extended = new Map<string, ts.ExtendedConfigCacheEntry>();
      const parsed = readTypeConfig(config, undefined, extended);
      if (!parsed) throw Error("Cannot read project " + config);
      for (const {
        extendedResult: { fileName },
      } of extended.values())
        canonical(fileName, [relative(root, config), relative(root, fileName)]);
      for (const ref of parsed.projectReferences ?? [])
        build(ts.resolveProjectReferencePath(ref));
      walk(parsed.options, [...parsed.fileNames, ...extra], config);
    }

    const owned = new Set(sources(dir));
    for (const file of tests) {
      const owner = /[/\\](motion(?:-v2)?)(?=[./\\-]|$)/.exec(
        relative(root, file),
      )?.[1];
      if (owner === basename(dir)) owned.add(file);
    }
    build(join(dir, "tsconfig.json"), [join(dir, "package.json"), ...owned]);
    for (const { parsed } of projects) {
      walk(
        parsed.options,
        parsed.fileNames.filter((file) => owned.has(file)),
      );
    }
  }
}
