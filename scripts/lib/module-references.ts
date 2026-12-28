import { readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import ts from "typescript";
import { readTypeConfig, type TypeProject } from "./type-coverage.js";
import { isCodeFile } from "../import-zones.mjs";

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
          `Computed import prevents isolation checks for ${file}: ${node.getText(source)}`,
        );
    }
    if (target && ts.isStringLiteralLike(target)) names.push(target.text);
    ts.forEachChild(node, collect);
  }
  collect(source);
  return names;
}

// [LAW:one-way-deps] Package identity and resolved path are independent
// evidence. Either can still be known when a dependency isn't installed.
type Reference = readonly [name: string, path?: string];

function* packageReferences(
  file: string,
  includeDev: boolean,
): Iterable<Reference> {
  const folder = dirname(file);
  const pkg = JSON.parse(readFileSync(file, "utf8"));
  if (pkg.name) yield [pkg.name];
  const groups = [
    pkg.dependencies,
    pkg.peerDependencies,
    pkg.optionalDependencies,
  ];
  if (includeDev) groups.push(pkg.devDependencies);
  for (const group of groups) {
    for (const [name, range] of Object.entries(group ?? {})) {
      const spec = String(range);
      const manifest = join("node_modules", name, "package.json");
      yield [name, ts.findConfigFile(folder, ts.sys.fileExists, manifest)];
      const alias = /^(?:npm|workspace):(@[^/]+\/[^@]+)/.exec(spec)?.[1];
      if (alias) yield [alias];
      const local = /^(?:file:|link:|workspace:(?=[./]))(.+)/.exec(spec)?.[1];
      if (local) yield [name, resolve(folder, local, "package.json")];
    }
  }
}

function* imports(
  file: string,
  configs: ts.CompilerOptions[],
): Iterable<Reference> {
  for (const name of references(file)) {
    yield [name];
    for (const config of configs) {
      const target = ts.resolveModuleName(
        name,
        file,
        config,
        ts.sys,
      ).resolvedModule;
      if (target)
        yield [target.packageId?.name ?? name, target.resolvedFileName];
      else if (name.startsWith(".")) yield [name, resolve(dirname(file), name)];
    }
  }
}

// [LAW:one-source-of-truth] A file may belong to several projects. Each
// package sees all applicable aliases, regardless of project order.
export function projectReferences(projects: readonly TypeProject[]) {
  const contexts = projects.map(({ parsed }) => ({
    files: new Set(parsed.fileNames),
    options: parsed.options,
  }));
  return function referencesFrom(dir: string) {
    const project = readTypeConfig(join(dir, "tsconfig.json"));
    if (!project) throw Error("Cannot read project in " + dir);
    return (file: string) => {
      if (basename(file) === "package.json")
        return packageReferences(file, dirname(file) === dir);
      if (!isCodeFile(file)) return [];
      const configs = [project.options];
      for (const { files, options } of contexts)
        if (files.has(file)) configs.push(options);
      return imports(file, configs);
    };
  };
}
