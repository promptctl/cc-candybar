// [LAW:one-way-deps] Follow dependencies from each package independently, including
// imports that disappear from JS and helpers outside the package directory.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { readTypeConfig, readTypeProjects } from "./type-coverage.js";
import { CODE_EXTENSIONS, isCodeFile, TEST_ROOTS } from "../import-zones.mjs";

// [LAW:single-enforcer] A single syntax walk covers erased and runtime edges.
// A computed loader target cannot prove the package independent.
function references(file: string) {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
  );
  const names = source.typeReferenceDirectives.map((ref) => ref.fileName);
  for (const ref of source.referencedFiles)
    names.push(resolve(dirname(file), ref.fileName));
  function collect(node: ts.Node) {
    let target: ts.Node | undefined;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
      target = node.moduleSpecifier;
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
      target = node.argument.literal;
    else if (ts.isExternalModuleReference(node)) target = node.expression;
    else if (
      ts.isCallExpression(node) &&
      ["import", "require", "require.resolve", "module.require"].includes(
        node.expression.getText(source),
      )
    ) {
      target = node.arguments[0];
      if (!target || !ts.isStringLiteralLike(target))
        throw Error(
          `Cannot establish motion package isolation for ${file}: ${node.getText(source)}`,
        );
    }
    if (target && ts.isStringLiteralLike(target)) names.push(target.text);
    ts.forEachChild(node, collect);
  }
  collect(source);
  return names;
}

function under(file: string, dir: string) {
  return file === dir || file.startsWith(dir + sep);
}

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
  const options = new Map<string, ts.CompilerOptions>();
  for (const { parsed } of projects)
    for (const file of parsed.fileNames) options.set(file, parsed.options);
  const tests = TEST_ROOTS.flatMap((dir) => sources(join(root, dir)));
  const legacy = join(root, "packages/motion");
  const next = join(root, "packages/motion-v2");
  // Either source tree can be absent in an isolated build.
  check(legacy, next, "@promptctl/candymotion");
  check(next, legacy, "@promptctl/motion");

  function check(dir: string, other: string, forbidden: string) {
    if (!existsSync(dir)) return;
    const project = readTypeConfig(join(dir, "tsconfig.json"));
    if (!project) throw Error("Cannot read project in " + dir);
    const config = project.options;
    const visited = new Set<string>();
    function reject(chain: string[]): never {
      throw Error(
        `Motion package isolation: ${chain.join(" -> ")} reaches ${forbidden}`,
      );
    }

    function dependencies(file: string, chain: string[]) {
      const folder = dirname(file);
      const pkg = JSON.parse(readFileSync(file, "utf8"));
      if (pkg.name === forbidden) reject(chain);
      const groups = [
        pkg.dependencies,
        pkg.peerDependencies,
        pkg.optionalDependencies,
      ];
      if (folder === dir) groups.push(pkg.devDependencies);
      for (const group of groups) {
        for (const [name, range] of Object.entries(group ?? {})) {
          const trail = [...chain, name];
          const spec = String(range);
          const alias = /^(?:npm|workspace):(@[^/]+\/[^@]+)/.exec(spec)?.[1];
          if (name === forbidden || alias === forbidden) reject(trail);
          const installed = ts.findConfigFile(
            folder,
            ts.sys.fileExists,
            join("node_modules", name, "package.json"),
          );
          if (installed) visit(installed, trail);
          if (/^(?:file:|link:|workspace:[./])/.test(spec)) {
            const local = spec.slice(spec.indexOf(":") + 1);
            visit(resolve(folder, local, "package.json"), trail);
          }
        }
      }
    }

    function visit(path: string, chain: string[]) {
      const file = existsSync(path) ? realpathSync(path) : path;
      if (under(file, other)) reject(chain);
      if (visited.has(file) || !existsSync(file)) return;
      visited.add(file);
      if (file.endsWith(sep + "package.json")) return dependencies(file, chain);
      if (!isCodeFile(file)) return;
      for (const id of references(file)) {
        const trail = [...chain, id];
        if (id === forbidden || id.startsWith(forbidden + "/")) reject(trail);
        for (const settings of new Set([config, options.get(file) ?? config])) {
          const resolved = ts.resolveModuleName(
            id,
            file,
            settings,
            ts.sys,
          ).resolvedModule;
          if (resolved?.packageId?.name === forbidden) reject(trail);
          const target =
            resolved?.resolvedFileName ??
            (id.startsWith(".") ? resolve(dirname(file), id) : undefined);
          if (target) visit(target, trail);
        }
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
