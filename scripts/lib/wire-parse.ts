// [LAW:one-source-of-truth] The renderer wire's types are the one statement
// of what crosses between the host and a renderer; the parse each side reads
// a line with is DERIVED from them here, by the TypeScript checker, and
// committed. Neither side holds a hand-kept copy of the shape, and no version
// number stands in for it: a renderer from another build is read for what it
// actually sends. The fix for a stale parse is always `pnpm gen:wire`, never
// an edit to the generated file; `check:wire` fails a PR whose parse is stale.
//
// [LAW:types-are-the-program] What crosses is what JSON carries: primitives,
// literals, unions, objects, records, tuples and lists, with nothing JSON
// would lose or change on the way (a function, a Map, `undefined` in a list
// or as a record's value, `any`). A tagged type (a primitive or object with a
// phantom symbol brand) is read by its own parser, from the registry
// (src/renderer-interface/wire-brands.ts), so its rules hold for a peer of any
// build. Generation fails, naming the path, on anything else.

import { dirname, relative, resolve } from "node:path";
import ts from "typescript";

// The parse, from the repository's root.
export const WIRE_PARSE_FILE = "src/renderer-interface/wire-parse.generated.ts";

// The module that marks where the wire grows and which fields a record has
// retired, and says what an unknown form carries.
const UNKNOWN_FILE = "src/renderer-interface/unknown.ts";

// A type a reader is exported for, by the module that exports it.
export interface WireRoot {
  readonly file: string;
  readonly type: string;
}

// Each line a peer reads, each entry replay reads, the input of a turn
// replay cannot read whole, and a session's history, navigation and edit
// files, each holding a type the wire also carries: the roots the parse is generated from, each with the
// name its reader is exported under.
const ROOTS: readonly WireRoot[] = [
  { file: "src/render/drawn-link.ts", type: "DrawnLink" },
  { file: "src/renderer-interface/wire.ts", type: "HostLine" },
  { file: "src/renderer-interface/wire.ts", type: "RendererLine" },
  { file: "src/renderer-interface/recording.ts", type: "RecordingEntry" },
  { file: "src/renderer-interface/interface.ts", type: "EventInput" },
  { file: "src/renderer-interface/history-storage.ts", type: "SessionHistory" },
  {
    file: "src/renderer-interface/navigation-storage.ts",
    type: "StoredNavigation",
  },
  { file: "src/renderer-interface/edit-storage.ts", type: "StoredEdit" },
];

// What emitting every reader made, that the parse's own declarations spell.
interface Made {
  readonly brands: ReadonlyMap<string, string>;
  readonly fields: ReadonlySet<string>;
}

// What the parse declares besides its readers and constants, each by the
// name it declares. [LAW:one-source-of-truth] No imported type takes one of
// these names.
const OWN: Readonly<Record<string, (made: Made) => readonly string[]>> = {
  BRANDS: () => [`import { BRANDS } from "./wire-brands.js";`],
  w: () => [`import * as w from "./wire-read.js";`],
  Read: () => [`import type { Read } from "./wire-read.js";`],
  Unbranded: () => [
    "",
    "// A tagged object as the wire carries it: its symbol brand is no field.",
    "export type Unbranded<T> = {",
    "  readonly [K in keyof T as K extends symbol ? never : K]: T[K];",
    "};",
  ],
  WireBrands: ({ brands }) => [
    "",
    "// The parser each tagged type the wire reaches is read by.",
    "export interface WireBrands {",
    ...[...brands]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, signature]) => `  readonly ${name}: ${signature};`),
    "}",
  ],
  WIRE_FIELDS: ({ fields }) => [
    "",
    "// Every field the wire's types declare. A key of a read value named here",
    "// is a word of the contract; any other is data.",
    `export const WIRE_FIELDS: ReadonlySet<string> = new Set(${JSON.stringify([...fields].sort())});`,
  ],
};

type Literal = string | number | boolean;

// unknown.ts's marks and the unknown form's own fields, as the checker reads
// their declarations.
interface Marks {
  // The key of the property that marks an item of a form this build lacks.
  readonly form: ts.__String;
  // The key of the property that names a record's fields this build lacks.
  readonly fields: ts.__String;
  // The key of the property that names the fields a record has retired.
  readonly retired: ts.__String;
  // The fields an unknown form has besides those its union's forms share.
  readonly own: ReadonlySet<string>;
  // The value an unknown form's tag holds.
  readonly tag: string;
}

class Unrepresentable extends Error {}

class Emitter {
  private readonly checker: ts.TypeChecker;
  private readonly marks: Marks;
  private readonly readers = new Map<ts.Type, string>();
  private readonly emitting = new Set<ts.Type>();
  private readonly inferred = new Set<ts.Type>();
  private readonly functions: string[] = [];
  private readonly constants = new Map<
    string,
    { readonly name: string; readonly declaration: string }
  >();
  private readonly typeImports = new Map<string, Set<string>>();
  private readonly brands = new Map<string, string>();
  private readonly fields = new Set<string>();
  private readonly taken = new Set<string>();
  private readonly localNames = new Map<ts.Symbol, string>();
  private readonly localTaken = new Set(Object.keys(OWN));
  private readonly path: string[] = [];

  constructor(
    private readonly program: ts.Program,
    private readonly repo: string,
  ) {
    this.checker = program.getTypeChecker();
    this.marks = this.marksOf();
  }

  root(file: string, type: string): void {
    const symbol = this.exported(resolve(this.repo, file), type);
    if (symbol === undefined)
      throw new Unrepresentable(`${file} exports no ${type}`);
    const t = this.checker.getDeclaredTypeOfSymbol(symbol);
    this.path.push(type);
    const reader = this.reader(t);
    this.path.pop();
    this.functions.push(
      `export const read${type}: Read<${this.importType(symbol)}> = ${reader};`,
    );
  }

  source(): string {
    const imports = [...this.typeImports]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(
        ([from, names]) =>
          `import type { ${[...names].sort().join(", ")} } from "${from}";`,
      );
    const made: Made = { brands: this.brands, fields: this.fields };
    return [
      "// Generated by scripts/gen-wire-parse.ts from the renderer wire's types.",
      "// Do not edit: run `pnpm gen:wire`. `pnpm check:wire` fails while this",
      "// differs from what the types generate.",
      "",
      ...imports,
      ...Object.values(OWN).flatMap((declare) => declare(made)),
      "",
      ...[...this.constants.values()].map((c) => c.declaration),
      "",
      ...this.functions,
      "",
    ].join("\n");
  }

  private fail(reason: string): never {
    throw new Unrepresentable(`${this.path.join(" › ")}: ${reason}`);
  }

  private text(t: ts.Type): string {
    return this.checker.typeToString(
      t,
      undefined,
      ts.TypeFormatFlags.NoTruncation,
    );
  }

  private exported(file: string, name: string): ts.Symbol | undefined {
    const source = this.program.getSourceFile(file);
    const module = source && this.checker.getSymbolAtLocation(source);
    return module
      ? this.checker.getExportsOfModule(module).find((s) => s.name === name)
      : undefined;
  }

  // [LAW:one-source-of-truth] The marks are told apart by the symbols
  // unknown.ts exports, so a mark renamed or moved there is still the one
  // read here.
  private marksOf(): Marks {
    const file = resolve(this.repo, UNKNOWN_FILE);
    const symbol = (name: string): ts.Symbol => {
      const found = this.exported(file, name);
      if (found === undefined)
        throw new Unrepresentable(`${UNKNOWN_FILE} exports no ${name}`);
      return found;
    };
    const key = (name: string): ts.__String => {
      const t = this.checker.getTypeOfSymbol(symbol(name));
      if (!(t.flags & ts.TypeFlags.UniqueESSymbol))
        throw new Unrepresentable(`${UNKNOWN_FILE}'s ${name} is no symbol`);
      return (t as ts.UniqueESSymbolType).escapedName;
    };
    const tag = this.checker.getTypeOfSymbol(symbol("UNKNOWN_TAG"));
    if (!tag.isStringLiteral())
      throw new Unrepresentable(`${UNKNOWN_FILE}'s UNKNOWN_TAG is no string`);
    const own = this.checker.getDeclaredTypeOfSymbol(symbol("UnknownOwn"));
    return {
      form: key("UNKNOWN"),
      fields: key("UNKNOWN_FIELDS"),
      retired: key("RETIRED_FIELDS"),
      own: new Set(this.checker.getPropertiesOfType(own).map((p) => p.name)),
      tag: tag.value,
    };
  }

  // Whether a named type can be imported here: this repository's module
  // exports it under its name. A package's types are spelled by the checker
  // where they are used, never imported by a path into node_modules.
  private importable(symbol: ts.Symbol | undefined): boolean {
    const declaration = symbol?.declarations?.[0];
    if (symbol === undefined || declaration === undefined) return false;
    const file = declaration.getSourceFile().fileName;
    if (file.includes("/node_modules/")) return false;
    return this.exported(file, symbol.name) === symbol;
  }

  // The local name a named type is imported under: its own, unless another
  // module's type took it first.
  private importType(symbol: ts.Symbol): string {
    const known = this.localNames.get(symbol);
    if (known !== undefined) return known;
    const declaration = symbol.declarations?.[0];
    if (declaration === undefined)
      return this.fail(`${symbol.name} has no declaration to import it from`);
    const file = relative(
      dirname(resolve(this.repo, WIRE_PARSE_FILE)),
      declaration.getSourceFile().fileName,
    );
    const module = file.replace(/(\.d)?\.ts$/, ".js");
    if (module === file)
      return this.fail(
        `${symbol.name} is declared in ${file}, which no module import names`,
      );
    const from = module.startsWith(".") ? module : `./${module}`;
    let local = symbol.name;
    for (let n = 2; this.localTaken.has(local); n++)
      local = `${symbol.name}_${n}`;
    this.localTaken.add(local);
    this.localNames.set(symbol, local);
    const names = this.typeImports.get(from) ?? new Set<string>();
    names.add(local === symbol.name ? local : `${symbol.name} as ${local}`);
    this.typeImports.set(from, names);
    return local;
  }

  // The name a type's reader is declared under: its own name where it has
  // one this module can import, so the compiler checks the reader against it.
  private named(t: ts.Type): string | null {
    const symbol =
      t.aliasSymbol && !t.aliasTypeArguments?.length
        ? t.aliasSymbol
        : !t.aliasSymbol &&
            t.flags & ts.TypeFlags.Object &&
            (t as ts.ObjectType).objectFlags & ts.ObjectFlags.Interface &&
            !(t as ts.InterfaceType).typeParameters?.length
          ? t.symbol
          : undefined;
    return symbol !== undefined && this.importable(symbol)
      ? this.importType(symbol)
      : null;
  }

  private fresh(base: string): string {
    const stem = `read_${base
      .replace(/[^A-Za-z0-9]+/g, "_")
      .replace(/^_|_$/g, "")
      .slice(0, 40)}`;
    let name = stem;
    for (let n = 2; this.taken.has(name); n++) name = `${stem}_${n}`;
    this.taken.add(name);
    return name;
  }

  private constant(key: string, declare: (name: string) => string): string {
    const existing = this.constants.get(key);
    if (existing !== undefined) return existing.name;
    const name = `C${this.constants.size}`;
    this.constants.set(key, { name, declaration: declare(name) });
    return name;
  }

  private keys(names: readonly string[]): string {
    const list = JSON.stringify(names);
    return this.constant(
      `keys:${list}`,
      (name) => `const ${name} = new Set(${list});`,
    );
  }

  // The reader of a value that is one of `values`. True and false are every
  // boolean.
  private literals(values: readonly Literal[]): string {
    if (values.length === 2 && values.includes(true) && values.includes(false))
      return "w.boolean";
    const spelled = values.map((v) => JSON.stringify(v)).join(", ");
    return this.constant(
      `literals:${spelled}`,
      (name) =>
        `const ${name} = w.${values.length === 1 ? "literal" : "oneOf"}(${spelled});`,
    );
  }

  // The values `types` hold when each is a literal, else null. An `undefined`
  // member is passed over: JSON leaves out a field held at it.
  private literalsOf(types: readonly ts.Type[]): Literal[] | null {
    const values: Literal[] = [];
    for (const u of types) {
      if (u.flags & ts.TypeFlags.Undefined) continue;
      if (u.isStringLiteral() || u.isNumberLiteral()) values.push(u.value);
      else if (u.flags & ts.TypeFlags.BooleanLiteral)
        values.push(
          this.checker.isTypeAssignableTo(u, this.checker.getTrueType()),
        );
      else return null;
    }
    return values.length > 0 ? values : null;
  }

  // The reader of `t`: a helper for a primitive or a literal, else a function
  // declared once per type, whose body is written on first use.
  reader(t: ts.Type): string {
    const f = t.flags;
    if (f & (ts.TypeFlags.Any | ts.TypeFlags.Unknown))
      return this.fail(`${this.text(t)} says nothing of what crosses`);
    if (f & ts.TypeFlags.String) return "w.string";
    if (f & ts.TypeFlags.Number) return "w.number";
    if (f & ts.TypeFlags.Null) return "w.nothing";
    const values = this.literalsOf(t.isUnion() ? t.types : [t]);
    if (values !== null) return this.literals(values);
    const known = this.readers.get(t);
    if (known !== undefined) {
      // A reader of a type still being written refers to itself: only one
      // whose return type is declared can, so the compiler infers no cycle.
      if (this.emitting.has(t) && this.inferred.has(t))
        return this.fail(
          `${this.text(t)} refers to itself but has no exported name to declare its reader's type with`,
        );
      return known;
    }
    const annotation = this.named(t);
    const name = this.fresh(annotation ?? this.text(t));
    this.readers.set(t, name);
    if (annotation === null) this.inferred.add(t);
    this.emitting.add(t);
    const returns = annotation === null ? "" : `: ${annotation}`;
    const body = this.body(t, name);
    this.emitting.delete(t);
    this.functions.push(`function ${name}(v: unknown)${returns} {\n${body}\n}`);
    return name;
  }

  private body(t: ts.Type, name: string): string {
    if (t.isUnion()) return this.union(t);
    const brands = this.brandsOf(t);
    if (brands.length > 1)
      return this.fail(
        `${this.text(t)} carries ${brands.length} brands, and a type is read by one parser`,
      );
    if (
      t.isIntersection() &&
      t.types.some((m) => m.flags & (ts.TypeFlags.String | ts.TypeFlags.Number))
    )
      return this.primitiveBrand(t);
    if (!(t.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)))
      return this.fail(`${this.text(t)} does not cross as JSON`);
    if (this.checker.isTupleType(t)) return this.tuple(t as ts.TypeReference);
    if (this.checker.isArrayType(t)) {
      const [element] = this.checker.getTypeArguments(t as ts.TypeReference);
      if (element === undefined)
        return this.fail(`${this.text(t)} names no type of item`);
      if (this.mayBeUndefined(element))
        return this.fail(
          `${this.text(t)} holds undefined, which JSON writes as null`,
        );
      return `  return w.list(v, ${this.step("[item]", element)});`;
    }
    if (
      t.getCallSignatures().length > 0 ||
      t.getConstructSignatures().length > 0
    )
      return this.fail(`${this.text(t)} is a function`);
    if (this.isUnknownForm(t)) return this.unknownForm(t);
    if (brands.length === 1) return this.objectBrand(t, name);
    return this.object(t);
  }

  private step(label: string, t: ts.Type): string {
    this.path.push(label);
    const reader = this.reader(t);
    this.path.pop();
    return reader;
  }

  private symbolKeyed(p: ts.Symbol): boolean {
    return (
      p.escapedName.toString().startsWith("__@") ||
      !!(this.checker.getTypeOfSymbol(p).flags & ts.TypeFlags.UniqueESSymbol)
    );
  }

  // A symbol key crosses only as a brand: a tag the program declares on a
  // type. The standard library's symbols (an iterator, a string tag) name
  // behaviour, which JSON drops.
  private brandKeyed(p: ts.Symbol): boolean {
    return (
      this.symbolKeyed(p) &&
      this.mark(p) === null &&
      !(p.declarations ?? []).some((d) =>
        this.program.isSourceFileDefaultLibrary(d.getSourceFile()),
      )
    );
  }

  // The brands a type carries, on it or on any type it intersects.
  private brandsOf(t: ts.Type): ts.Symbol[] {
    return (t.isIntersection() ? t.types : [t])
      .flatMap((m) => this.checker.getPropertiesOfType(m))
      .filter((p) => this.brandKeyed(p));
  }

  // [LAW:single-enforcer] Which of unknown.ts's marks a property is: an
  // item's form for a tag this build lacks, a record's fields it lacks, or
  // the fields a record has retired. Only the parse fills the first two, and
  // nothing fills the third.
  private mark(p: ts.Symbol): "form" | "fields" | "retired" | null {
    const { form, fields, retired } = this.marks;
    return p.escapedName === form
      ? "form"
      : p.escapedName === fields
        ? "fields"
        : p.escapedName === retired
          ? "retired"
          : null;
  }

  private isUnknownForm(t: ts.Type): boolean {
    return this.checker
      .getPropertiesOfType(t)
      .some((p) => this.mark(p) === "form");
  }

  // A type that may be `undefined`, read as the rest of it: JSON leaves the
  // field out. A union's reader passes over its `undefined` member itself.
  private withoutUndefined(t: ts.Type): ts.Type {
    if (!t.isUnion()) return t;
    const [only, ...more] = t.types.filter(
      (m) => !(m.flags & ts.TypeFlags.Undefined),
    );
    return only !== undefined && more.length === 0 ? only : t;
  }

  private mayBeUndefined(t: ts.Type): boolean {
    return (
      t.isUnion() && t.types.some((m) => !!(m.flags & ts.TypeFlags.Undefined))
    );
  }

  // A record: the fields it declares, each by its reader, and what it holds
  // besides them.
  private object(t: ts.Type): string {
    const all = this.checker.getPropertiesOfType(t);
    const props = all.filter(
      (p) => !this.brandKeyed(p) && this.mark(p) === null,
    );
    // [LAW:dataflow-not-control-flow] A retired field is a name the read
    // takes and no field it reads, so a line that carries one is read as one
    // that does not: only `fieldLines` puts a value in the record.
    const named = this.keys([
      ...props.map((p) => p.name),
      ...this.retired(t, all, props),
    ]);
    const others = this.others(t, all, named);
    return [
      `  const o = ${others === null ? `w.closedFields(v, ${named})` : "w.openFields(v)"};`,
      `  return {`,
      ...(others === null ? [] : [`    ${others},`]),
      ...this.fieldLines(props),
      `  };`,
    ].join("\n");
  }

  // The fields a record has retired, by name.
  private retired(
    t: ts.Type,
    all: readonly ts.Symbol[],
    props: readonly ts.Symbol[],
  ): readonly string[] {
    const mark = all.find((p) => this.mark(p) === "retired");
    if (mark === undefined) return [];
    const names = this.checker.getTypeOfSymbol(mark);
    const retired = this.literalsOf(names.isUnion() ? names.types : [names]);
    if (retired === null)
      return this.fail(`${this.text(t)} names no field it has retired`);
    const kept = props.find((p) => retired.includes(p.name));
    if (kept !== undefined)
      return this.fail(
        `${this.text(t)} has retired ${kept.name}, a field it declares`,
      );
    return retired.map(String);
  }

  // What a record holds besides the fields its type names: the names of
  // fields it grows by, or any other key as data. Null for a record that
  // holds nothing else, whose read refuses a field its type does not name.
  private others(
    t: ts.Type,
    all: readonly ts.Symbol[],
    named: string,
  ): string | null {
    const grows = all.some((p) => this.mark(p) === "fields");
    const [index, ...more] = this.checker.getIndexInfosOfType(t);
    if (more.length > 0)
      return this.fail(`${this.text(t)} has two index signatures`);
    if (grows && index !== undefined)
      return this.fail(
        `${this.text(t)} grows by fields and also takes any key`,
      );
    if (grows) return `...w.unknownFields(o, ${named})`;
    if (index === undefined) return null;
    // A record's key held at `undefined` says something its absence does
    // not, and JSON drops the key.
    if (this.mayBeUndefined(index.type))
      return this.fail(
        `${this.text(t)} holds a value at undefined, which JSON drops`,
      );
    const key = this.keyReader(index.keyType);
    const value = this.step("[key]", this.withoutUndefined(index.type));
    return `...w.rest(o, ${named}, ${key}, ${value})`;
  }

  // Each field of `o` a record declares, read by its own reader.
  private fieldLines(props: readonly ts.Symbol[]): string[] {
    return props.map((p) => {
      if (this.symbolKeyed(p))
        return this.fail(
          `${this.checker.symbolToString(p)} is keyed by a symbol, which JSON drops`,
        );
      if (p.name === "__proto__")
        return this.fail(
          "a field named __proto__, which an object literal sets as its prototype",
        );
      this.fields.add(p.name);
      const key = JSON.stringify(p.name);
      const declared = this.checker.getTypeOfSymbol(p);
      const undefinedOnly = !!(declared.flags & ts.TypeFlags.Undefined);
      // [LAW:types-are-the-program] JSON drops a key held at undefined, so a
      // field that may hold it crosses as one its type lets be absent. A
      // required one would be read as absent, which its type says it never
      // is.
      if (
        !(p.flags & ts.SymbolFlags.Optional) &&
        (undefinedOnly || this.mayBeUndefined(declared))
      )
        return this.fail(
          `${p.name} is required but may hold undefined, which JSON drops`,
        );
      // A field whose type lets it be only absent refuses any value there.
      if (undefinedOnly) return `    ...w.absent(o, ${key}),`;
      const reader = this.step(p.name, this.withoutUndefined(declared));
      return p.flags & ts.SymbolFlags.Optional
        ? `    ...w.optional(o, ${key}, ${reader}),`
        : `    ${property(p.name)}: w.field(o, ${key}, ${reader}),`;
    });
  }

  // An item whose tag names no form this build has: the fields every form
  // shares, read as their forms declare them, the tag's unknown value, and
  // the unknown form's own fields. Its other fields are its form's, which
  // this build cannot read.
  private unknownForm(t: ts.Type): string {
    const tag = this.unknownTag(t);
    const annotation = this.named(t);
    if (annotation === null)
      return this.fail(
        `${this.text(t)} is an unknown form with no exported name`,
      );
    const { own } = this.marks;
    const shared = this.checker
      .getPropertiesOfType(t)
      .filter(
        (p) => this.mark(p) === null && p.name !== tag && !own.has(p.name),
      );
    for (const name of [tag, ...own]) this.fields.add(name);
    return [
      `  const o = w.openFields(v);`,
      `  return {`,
      ...this.fieldLines(shared),
      `    ${property(tag)}: w.UNKNOWN_TAG,`,
      `    ...w.unknownOf(o, ${JSON.stringify(tag)}),`,
      `  };`,
    ].join("\n");
  }

  private keyReader(key: ts.Type): string {
    if (key.flags & ts.TypeFlags.String) return "(k: string) => k";
    if (key.isIntersection())
      return `(k: string) => ${this.brandReader(key)}(k)`;
    return this.fail(`a record keyed by ${this.text(key)}`);
  }

  // The alias a tagged type is declared as. A record's key loses its alias,
  // so the alias is found where its brand's field is declared.
  private brandAlias(t: ts.Type): ts.Symbol | undefined {
    if (t.aliasSymbol !== undefined) return t.aliasSymbol;
    for (const p of this.brandsOf(t)) {
      let node: ts.Node | undefined = p.declarations?.[0];
      while (node !== undefined && !ts.isTypeAliasDeclaration(node))
        node = node.parent;
      if (node !== undefined)
        return this.checker.getSymbolAtLocation(node.name);
    }
    // A tagged record that grows is its tagged member and its growth, so the
    // member's name is the record's.
    if (t.isIntersection()) {
      const [tagged, ...more] = t.types.filter(
        (member) => this.brandsOf(member).length > 0,
      );
      if (tagged !== undefined && more.length === 0) return tagged.symbol;
    }
    return t.symbol;
  }

  private brandName(t: ts.Type): string {
    const alias = this.brandAlias(t);
    if (alias === undefined || !this.importable(alias))
      return this.fail(
        `${this.text(t)} is a tagged type with no exported name to register its parser under`,
      );
    return this.importType(alias);
  }

  private brandReader(t: ts.Type): string {
    const name = this.brandName(t);
    this.brands.set(name, `(value: unknown) => ${name}`);
    return `BRANDS.${name}`;
  }

  private primitiveBrand(t: ts.Type): string {
    return `  return ${this.brandReader(t)}(v);`;
  }

  private objectBrand(t: ts.Type, name: string): string {
    const brand = this.brandName(t);
    this.brands.set(brand, `(value: Unbranded<${brand}>) => ${brand}`);
    const structure = this.fresh(`${name.replace(/^read_/, "")}_fields`);
    this.functions.push(
      `function ${structure}(v: unknown) {\n${this.object(t)}\n}`,
    );
    return `  return BRANDS.${brand}(${structure}(v));`;
  }

  private tuple(t: ts.TypeReference): string {
    const target = t.target as ts.TupleType;
    const elements = this.checker.getTypeArguments(t);
    const items = elements.map((element, i) => {
      const flag = target.elementFlags[i];
      const reader = this.step(`[${i}]`, element);
      if (flag === undefined)
        return this.fail(`${this.text(t)} says nothing of its item ${i}`);
      if (flag & ts.ElementFlags.Required) return `w.item(t, ${i}, ${reader})`;
      if (!(flag & ts.ElementFlags.Rest))
        return this.fail(`${this.text(t)} has an optional or variadic element`);
      // Items after a rest leave where it ends to a guess.
      if (i !== elements.length - 1)
        return this.fail(`${this.text(t)} has a rest before its last item`);
      return `...w.itemsFrom(t, ${i}, ${reader})`;
    });
    return [
      `  const t = w.items(v, ${target.minLength}, ${target.hasRestElement ? "null" : elements.length});`,
      `  return w.tupleOf(${items.join(", ")});`,
    ].join("\n");
  }

  private union(t: ts.UnionType): string {
    const members = t.types.filter((m) => !(m.flags & ts.TypeFlags.Undefined));
    if (members.length === 0) return this.fail("a union of nothing");
    const lines: string[] = [];
    const of = (test: (m: ts.Type) => boolean) => members.filter(test);
    const nulls = of((m) => !!(m.flags & ts.TypeFlags.Null));
    const strings = of(
      (m) =>
        !!(m.flags & (ts.TypeFlags.String | ts.TypeFlags.StringLiteral)) ||
        (m.isIntersection() &&
          m.types.some((p) => !!(p.flags & ts.TypeFlags.String))),
    );
    const numbers = of(
      (m) =>
        !!(m.flags & (ts.TypeFlags.Number | ts.TypeFlags.NumberLiteral)) ||
        (m.isIntersection() &&
          m.types.some((p) => !!(p.flags & ts.TypeFlags.Number))),
    );
    const booleans = of((m) => !!(m.flags & ts.TypeFlags.BooleanLiteral));
    const scalar = new Set([...nulls, ...strings, ...numbers, ...booleans]);
    const objects = members.filter((m) => !scalar.has(m));
    if (nulls.length > 0) lines.push("  if (v === null) return null;");
    if (strings.length > 0)
      lines.push(
        `  if (typeof v === "string") return ${this.scalars(strings)}(v);`,
      );
    if (numbers.length > 0)
      lines.push(
        `  if (typeof v === "number") return ${this.scalars(numbers)}(v);`,
      );
    if (booleans.length > 0)
      lines.push(
        `  if (typeof v === "boolean") return ${this.scalars(booleans)}(v);`,
      );
    const lists = objects.filter(
      (m) => this.checker.isArrayType(m) || this.checker.isTupleType(m),
    );
    const records = objects.filter((m) => !lists.includes(m));
    if (lists.length > 0)
      lines.push(`  if (Array.isArray(v)) ${this.lists(lists)}`);
    if (records.length > 0) lines.push(this.records(records));
    else
      lines.push(
        `  return w.unread(\`expected ${this.text(t).replace(/[`\\$]/g, "")}, found \${JSON.stringify(v)?.slice(0, 80)}\`);`,
      );
    return lines.join("\n");
  }

  // Members told apart by nothing but trying them, in the order declared.
  private choice(members: readonly ts.Type[]): string {
    const [only, ...more] = members;
    if (only !== undefined && more.length === 0) return this.reader(only);
    const readers = members.map((m, i) => this.step(`|${i}`, m));
    return `w.firstOf(${readers.join(", ")})`;
  }

  private scalars(members: readonly ts.Type[]): string {
    const wide = members.find(
      (m) => m.flags & (ts.TypeFlags.String | ts.TypeFlags.Number),
    );
    if (wide !== undefined) return this.reader(wide);
    const values = this.literalsOf(members);
    return values === null ? this.choice(members) : this.literals(values);
  }

  // Members grouped by each literal `valuesOf` finds in them, by its
  // spelling, and the members it finds none in.
  private grouped(
    members: readonly ts.Type[],
    valuesOf: (m: ts.Type) => Literal[] | null,
  ): { readonly groups: Map<string, ts.Type[]>; readonly untold: ts.Type[] } {
    const groups = new Map<string, ts.Type[]>();
    const untold: ts.Type[] = [];
    for (const m of members) {
      const values = valuesOf(m);
      if (values === null) untold.push(m);
      for (const value of values ?? []) {
        const key = JSON.stringify(value);
        groups.set(key, [...(groups.get(key) ?? []), m]);
      }
    }
    return { groups, untold };
  }

  // A switch over `subject`, each literal it may hold reading its members in
  // turn, and `otherwise` for any other.
  private switchOn(
    subject: string,
    groups: ReadonlyMap<string, readonly ts.Type[]>,
    otherwise: string,
  ): string {
    return [
      `  switch (${subject}) {`,
      ...[...groups].map(
        ([value, group]) =>
          `    case ${value}: return ${this.choice(group)}(v);`,
      ),
      `    default: return ${otherwise};`,
      `  }`,
    ].join("\n");
  }

  // List members: tuples each told apart by a literal first item are
  // switched on it, and any other lists are tried in turn.
  private lists(members: readonly ts.Type[]): string {
    const { groups, untold } = this.grouped(members, (m) => this.headOf(m));
    return members.length > 1 && untold.length === 0
      ? this.switchOn("w.head(v)", groups, "w.unknownHead(v)")
      : `return ${this.choice(members)}(v);`;
  }

  // The literals a tuple's first item holds, or null for any other list.
  private headOf(m: ts.Type): Literal[] | null {
    if (!this.checker.isTupleType(m)) return null;
    const [flag] = ((m as ts.TypeReference).target as ts.TupleType)
      .elementFlags;
    const [first] = this.checker.getTypeArguments(m as ts.TypeReference);
    return first !== undefined &&
      flag !== undefined &&
      flag & ts.ElementFlags.Required
      ? this.literalsOf(first.isUnion() ? first.types : [first])
      : null;
  }

  // Object members, dispatched on the one field whose literal tells each
  // apart, else tried in turn.
  private records(members: readonly ts.Type[]): string {
    const unknown = members.filter((m) => this.isUnknownForm(m));
    const known = members.filter((m) => !unknown.includes(m));
    const [grows, ...also] = unknown;
    if (also.length > 0)
      return this.fail(
        `a union has ${unknown.length} forms for a tag it lacks`,
      );
    // [LAW:types-are-the-program] A union the wire grows by is told apart by
    // the tag its unknown form names, and a tag none of its forms has is that
    // form's, so the rest of the line is read.
    if (grows === undefined && known.length === 1)
      return `  return ${this.choice(known)}(v);`;
    const discriminant =
      grows === undefined ? this.discriminant(known) : this.unknownTag(grows);
    if (discriminant === null) return `  return ${this.choice(known)}(v);`;
    const { groups, untold } = this.grouped(known, (m) =>
      this.tagValues(m, discriminant),
    );
    const [first] = untold;
    if (first !== undefined)
      return this.fail(
        `${this.text(first)} has no literal ${discriminant} to be told apart by`,
      );
    // [LAW:one-source-of-truth] The unknown tag names only the unknown form,
    // so no known form reads as one this build lacks.
    const { tag } = this.marks;
    const claimed = groups.get(JSON.stringify(tag));
    if (grows !== undefined && claimed !== undefined)
      return this.fail(
        `${claimed.map((m) => this.text(m)).join(", ")} is tagged ${JSON.stringify(tag)}, the tag of a form this build lacks`,
      );
    return this.switchOn(
      `w.tag(v, ${JSON.stringify(discriminant)})`,
      groups,
      grows === undefined
        ? `w.unknownTag(v, ${JSON.stringify(discriminant)})`
        : `${this.step("[unknown]", grows)}(v)`,
    );
  }

  // The tag an unknown form stands in for.
  private unknownTag(form: ts.Type): string {
    const mark = this.checker
      .getPropertiesOfType(form)
      .find((p) => this.mark(p) === "form");
    const tag = mark && this.checker.getTypeOfSymbol(mark);
    return tag?.isStringLiteral()
      ? tag.value
      : this.fail(`${this.text(form)} names no single tag it stands for`);
  }

  private tagValues(m: ts.Type, key: string): Literal[] | null {
    const p = this.checker.getPropertyOfType(m, key);
    if (p === undefined || p.flags & ts.SymbolFlags.Optional) return null;
    const t = this.checker.getTypeOfSymbol(p);
    return this.literalsOf(t.isUnion() ? t.types : [t]);
  }

  private discriminant(members: readonly ts.Type[]): string | null {
    const [first] = members;
    if (first === undefined) return this.fail("a union of no records");
    const candidates = this.checker
      .getPropertiesOfType(first)
      .map((p) => p.name)
      .sort((a, b) => (a === "kind" ? -1 : b === "kind" ? 1 : 0));
    for (const key of candidates)
      if (members.every((m) => this.tagValues(m, key) !== null)) return key;
    return null;
  }
}

// A field's name as an object literal spells it.
const property = (name: string): string =>
  /^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name);

// The parse generated from `roots`, as the emitter writes it.
export function wireParseText(
  root: string,
  roots: readonly WireRoot[] = ROOTS,
): string {
  const tsconfig = resolve(root, "tsconfig.json");
  const config = ts.getParsedCommandLineOfConfigFile(
    tsconfig,
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (d) => {
        throw new Error(ts.flattenDiagnosticMessageText(d.messageText, "\n"));
      },
    },
  );
  if (config === undefined)
    throw new Unrepresentable(`${tsconfig} gives no compiler options`);
  const program = ts.createProgram(
    [...new Set([UNKNOWN_FILE, ...roots.map((r) => r.file)])].map((file) =>
      resolve(root, file),
    ),
    config.options,
  );
  const emitter = new Emitter(program, root);
  for (const { file, type } of roots) emitter.root(file, type);
  return emitter.source();
}

// The parse as it is committed: formatted. Prettier loads only here, so a
// test of the emitter runs without it.
export async function wireParseSource(root: string): Promise<string> {
  const { format } = await import("prettier");
  return format(wireParseText(root), { parser: "typescript" });
}
