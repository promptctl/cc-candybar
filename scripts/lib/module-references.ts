import { readFileSync } from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve as resolveImport } from "import-meta-resolve";
import ts from "typescript";

// [LAW:one-way-deps] Package identity and resolved path are independent
// evidence. Either can still be known when a dependency isn't installed.
export type Reference = readonly [
  name: string,
  path?: string,
  execute?: boolean,
];

export function* packageReferences(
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

// [LAW:locality-or-seam] A local function called require does not load a
// package. Bind just this file to distinguish local names and Node loaders.
function loaderBindings(source: ts.SourceFile) {
  const nodeModule = (node?: ts.Expression) =>
    node &&
    ts.isStringLiteral(node) &&
    ["node:module", "module"].includes(node.text);
  const options = { allowJs: true, noResolve: true, noLib: true, types: [] };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = (file) =>
    file === source.fileName ? source : undefined;
  const checker = ts
    .createProgram([source.fileName], options, host)
    .getTypeChecker();

  function binding(
    node: ts.Expression,
    seen = new Set<ts.Node>(),
  ): string | undefined {
    if (seen.has(node)) return;
    seen.add(node);
    if (ts.isParenthesizedExpression(node) || ts.isAwaitExpression(node))
      return binding(node.expression, seen);
    if (
      ts.isMetaProperty(node) &&
      node.keywordToken === ts.SyntaxKind.ImportKeyword
    )
      return "import.meta";
    if (ts.isIdentifier(node)) {
      const decl = checker.getSymbolAtLocation(node)?.declarations?.[0];
      if (!decl)
        return node.text === "require" || node.text === "module"
          ? node.text
          : undefined;
      if (ts.isVariableDeclaration(decl) && decl.initializer)
        return binding(decl.initializer, seen);
      if (ts.isBindingElement(decl) && ts.isObjectBindingPattern(decl.parent)) {
        const owner = decl.parent.parent;
        if (
          ts.isVariableDeclaration(owner) &&
          owner.initializer &&
          binding(owner.initializer, seen) === "module"
        )
          return (decl.propertyName ?? decl.name).getText(source);
      }
      if (
        ts.isImportSpecifier(decl) ||
        ts.isNamespaceImport(decl) ||
        ts.isImportClause(decl)
      ) {
        const statement = ts.findAncestor(decl, ts.isImportDeclaration);
        if (!nodeModule(statement?.moduleSpecifier)) return;
        if (ts.isImportSpecifier(decl))
          return (decl.propertyName ?? decl.name).text;
        return "module";
      }
    }
    if (ts.isPropertyAccessExpression(node)) {
      const owner = binding(node.expression, seen);
      if (owner === "module") return node.name.text;
      if (owner === "import.meta" && node.name.text === "resolve")
        return "import";
      if (owner === "require" && node.name.text === "resolve") return "require";
    }
    if (ts.isCallExpression(node)) {
      const call = binding(node.expression, seen);
      if (call === "createRequire") return "require";
      if (
        (call === "require" ||
          node.expression.kind === ts.SyntaxKind.ImportKeyword) &&
        nodeModule(node.arguments[0])
      )
        return "module";
    }
    return undefined;
  }
  return binding;
}

function runtimeTarget(file: string, name: string, mode: ts.ResolutionMode) {
  try {
    if (mode === ts.ModuleKind.CommonJS)
      return createRequire(file).resolve(name);
    const url = resolveImport(name, pathToFileURL(file).href);
    if (url.startsWith("file:")) return fileURLToPath(url);
  } catch (error) {
    // An absent optional package or an erased source path may still resolve
    // as a type. The specifier and relative path remain boundary evidence.
    if (
      !(
        error instanceof Error &&
        "code" in error &&
        [
          "MODULE_NOT_FOUND",
          "ERR_MODULE_NOT_FOUND",
          "ERR_PACKAGE_PATH_NOT_EXPORTED",
          "ERR_PACKAGE_IMPORT_NOT_DEFINED",
          "ERR_UNSUPPORTED_DIR_IMPORT",
        ].includes(String(error.code))
      )
    )
      throw error;
  }
  return undefined;
}

export function typeReference(
  file: string,
  name: string,
  options: ts.CompilerOptions,
): Reference {
  const target = ts.resolveTypeReferenceDirective(
    name,
    file,
    options,
    ts.sys,
  ).resolvedTypeReferenceDirective;
  return [target?.packageId?.name ?? name, target?.resolvedFileName];
}

// [LAW:one-way-deps] A declaration can hide a different runtime entry.
// An erased use must not make that executable entry reachable.
export function imports(
  file: string,
  options: ts.CompilerOptions,
  execute: boolean,
) {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    {
      languageVersion: ts.ScriptTarget.Latest,
      impliedNodeFormat: ts.getImpliedNodeFormatForFile(
        file,
        undefined,
        ts.sys,
        options,
      ),
    },
    true,
  );
  const result: Reference[] = [];
  for (const ref of source.typeReferenceDirectives)
    result.push([ref.fileName], typeReference(file, ref.fileName, options));
  for (const ref of source.referencedFiles)
    result.push([ref.fileName, resolve(dirname(file), ref.fileName)]);

  function follow(
    target: ts.Expression | undefined,
    runtime: boolean,
    mode?: ts.ResolutionMode,
  ) {
    if (!target || !ts.isStringLiteralLike(target)) {
      // Installed libraries can select a native binary at runtime. Check
      // their declared dependencies and each statically named import.
      if (file.includes(sep + "node_modules" + sep)) return;
      throw Error(
        `Computed import prevents isolation checks for ${file}: ${target?.getText(source)}`,
      );
    }
    const name = target.text;
    if (isBuiltin(name)) return;
    result.push([name]);
    mode ??= ts.getModeForUsageLocation(source, target, options);
    const resolved = ts.resolveModuleName(
      name,
      file,
      options,
      ts.sys,
      undefined,
      undefined,
      mode,
    ).resolvedModule;
    const live = runtime && execute && !source.isDeclarationFile;
    if (resolved)
      result.push([
        resolved.packageId?.name ?? name,
        resolved.resolvedFileName,
        live && !/\.d\.[cm]?ts$/.test(resolved.resolvedFileName),
      ]);
    if (live) {
      const path = runtimeTarget(file, name, mode);
      if (path) result.push([name, path, true]);
    }
    if (!resolved && name.startsWith("."))
      result.push([name, resolve(dirname(file), name), live]);
  }

  // [LAW:one-source-of-truth] With verbatim emit, inline type specifiers
  // leave an empty import or export that still loads the module.
  function executes(node: ts.ImportDeclaration | ts.ExportDeclaration) {
    const clause = ts.isImportDeclaration(node) ? node.importClause : node;
    if (clause?.isTypeOnly) return false;
    if (!clause || options.verbatimModuleSyntax) return true;
    const names = ts.isImportClause(clause)
      ? clause.namedBindings
      : clause.exportClause;
    if (ts.isImportClause(clause) && clause.name) return true;
    return (
      !names ||
      !("elements" in names) ||
      !names.elements.length ||
      names.elements.some((specifier) => !specifier.isTypeOnly)
    );
  }
  let loader: ReturnType<typeof loaderBindings> | undefined;
  function collect(node: ts.Node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) follow(node.moduleSpecifier, executes(node));
    } else if (ts.isJSDocImportTag(node)) follow(node.moduleSpecifier, false);
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
      follow(node.argument.literal, false);
    else if (ts.isExternalModuleReference(node))
      follow(node.expression, !node.parent.isTypeOnly, ts.ModuleKind.CommonJS);
    else if (ts.isCallExpression(node)) {
      const kind =
        node.expression.kind === ts.SyntaxKind.ImportKeyword
          ? "import"
          : (loader ??= loaderBindings(source))(node.expression);
      if (kind === "import")
        follow(node.arguments[0], true, ts.ModuleKind.ESNext);
      if (kind === "require")
        follow(node.arguments[0], true, ts.ModuleKind.CommonJS);
    }
    // TypeScript stores parsed JSDoc outside the children visited by forEachChild.
    if ("jsDoc" in node && Array.isArray(node.jsDoc))
      for (const doc of node.jsDoc) collect(doc);
    ts.forEachChild(node, collect);
  }
  collect(source);
  return result;
}
