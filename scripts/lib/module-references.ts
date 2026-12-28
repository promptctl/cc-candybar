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
type Reference = { name: string; path?: string };

function* packageReferences(
  file: string,
  includeDev: boolean,
): Iterable<Reference> {
  const folder = dirname(file);
  const pkg = JSON.parse(readFileSync(file, "utf8"));
  if (pkg.name) yield { name: pkg.name };
  const groups = [
    pkg.dependencies,
    pkg.peerDependencies,
    pkg.optionalDependencies,
  ];
  if (includeDev) groups.push(pkg.devDependencies);
  for (const group of groups) {
    for (const [name, range] of Object.entries(group ?? {})) {
      const spec = String(range);
      yield {
        name,
        path: ts.findConfigFile(
          folder,
          ts.sys.fileExists,
          join("node_modules", name, "package.json"),
        ),
      };
      const alias = /^(?:npm|workspace):(@[^/]+\/[^@]+)/.exec(spec)?.[1];
      if (alias) yield { name: alias };
      if (/^(?:file:|link:|workspace:[./])/.test(spec))
        yield {
          name,
          path: resolve(
            folder,
            spec.slice(spec.indexOf(":") + 1),
            "package.json",
          ),
        };
    }
  }
}

function* moduleReferences(
  file: string,
  options: Set<ts.CompilerOptions>,
): Iterable<Reference> {
  if (!isCodeFile(file)) return;
  for (const name of references(file)) {
    yield { name };
    for (const config of options) {
      const target = ts.resolveModuleName(
        name,
        file,
        config,
        ts.sys,
      ).resolvedModule;
      if (target)
        yield {
          name: target.packageId?.name ?? name,
          path: target.resolvedFileName,
        };
      else if (name.startsWith("."))
        yield { name, path: resolve(dirname(file), name) };
    }
  }
}

// [LAW:locality-or-seam] A shared helper may have its own path aliases in
// addition to the consuming package's. Resolve under both configurations.
export function referencesFrom(dir: string, projects: readonly TypeProject[]) {
  const project = readTypeConfig(join(dir, "tsconfig.json"));
  if (!project) throw Error("Cannot read project in " + dir);
  const options = new Map<string, ts.CompilerOptions>();
  for (const { parsed } of projects)
    for (const file of parsed.fileNames) options.set(file, parsed.options);
  const fallback = project.options;
  return (file: string) =>
    basename(file) === "package.json"
      ? packageReferences(file, dirname(file) === dir)
      : moduleReferences(
          file,
          new Set([fallback, options.get(file) ?? fallback]),
        );
}
