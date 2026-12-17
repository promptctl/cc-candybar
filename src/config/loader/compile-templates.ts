import type { Engine, Template } from "@promptctl/go-template-js";
import { actionTemplates, type ResolvedActionDecl } from "../action.js";
import { disclosureGate } from "../disclosure.js";
import type {
  DslConfig,
  LayoutNode,
  PresetDecl,
  SegmentDecl,
} from "../dsl-types.js";
import { walkNodePaths } from "../dsl-types.js";
import { presetNames, presetRoot } from "../presets.js";
import { SEGMENT_TEMPLATE_FIELDS } from "./plugins.js";
import type { AuthoredRule } from "./projections.js";
import {
  compileHelpers,
  type HelperScope,
  parseInScope,
} from "./template-scope.js";

// What the compile stage reads of a config: every field that holds a template.
export interface TemplateInput {
  readonly config: Pick<DslConfig, "helpers" | "root" | "segments"> & {
    readonly actions: Readonly<Record<string, ResolvedActionDecl>>;
    readonly presets: Readonly<Record<string, Pick<PresetDecl, "root">>>;
  };
  readonly rules: readonly AuthoredRule[];
}

// Whether a segment declares partials of its own: the merge resolves an
// unwritten `partials` to none, so every segment answers, and one that owns
// none parses in the shared scope rather than a copy of it.
export const ownsPartials = (seg: SegmentDecl): boolean =>
  Object.keys(seg.partials).length > 0;

// Every template a config holds, parsed by one engine. A lookup of a source
// the stage did not parse is a defect in the build, never a judgement of the
// config's text: the stage and the build walk the same config.
export interface TemplateTable<T> {
  readonly helpers: HelperScope;
  // The templates parsed against the shared helpers: node templates, action
  // text, globals rules, and the fields of every segment without partials.
  shared(source: string): Template<T>;
  // A segment's own field, parsed against its partials over the helpers.
  segment(name: string, source: string): Template<T>;
  // Every parsed template with its text.
  readonly sources: ReadonlyMap<Template<T>, string>;
}

export type CompiledTemplates<T> =
  | { readonly kind: "compiled"; readonly table: TemplateTable<T> }
  | { readonly kind: "failed"; readonly issues: readonly TemplateIssue[] };

// [LAW:types-are-the-program] A template that does not parse, at its config
// path as keys, so a key holding a "." locates as itself.
export interface TemplateIssue {
  readonly at: readonly string[];
  readonly message: string;
}

// [LAW:single-enforcer] The templates a layout node draws on its own: its
// `when`, and a segment placement's disclosure gate, lead and trail. Children
// and a disclosure body are nodes of their own (walkNodePaths).
function nodeTemplates(
  node: LayoutNode,
): ReadonlyArray<readonly [field: string, source: string]> {
  const own: Array<readonly [string, string]> =
    node.when === undefined ? [] : [["when", node.when]];
  if (node.kind === "container") return own;
  return [
    ...own,
    ...(node.opens === undefined
      ? []
      : [["opens", disclosureGate(node.opens.ref)] as const]),
    ...(node.lead === undefined ? [] : [["lead", node.lead] as const]),
    ...(node.trail === undefined ? [] : [["trail", node.trail] as const]),
  ];
}

// A helper set's own error already names the helper it is in; a template's
// parse error is named by its path.
export const messageOf = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

// One template the config holds: its text, its config path, and the segment
// whose partials it parses over (null: the shared helpers alone).
export interface TemplateSite {
  readonly segment: string | null;
  readonly source: string;
  readonly at: readonly string[];
}

// [LAW:single-enforcer] Every template the build compiles, once each in
// config order: every segment field, every node template of every preset's
// tree, every action's text and every globals rule. The build's table and the
// load's judgement both fold over this, so no template field is parsed by one
// and missed by the other.
export function* templateSites({
  config,
  rules,
}: TemplateInput): IterableIterator<TemplateSite> {
  for (const [name, seg] of Object.entries(config.segments)) {
    const segment = ownsPartials(seg) ? name : null;
    for (const field of SEGMENT_TEMPLATE_FIELDS) {
      const source = seg[field];
      if (source !== undefined)
        yield { segment, source, at: ["segments", name, field] };
    }
  }
  for (const name of presetNames(config.presets)) {
    const { node: root, path: rootPath } = presetRoot(config, name);
    for (const [node, path] of walkNodePaths(root, rootPath))
      for (const [field, source] of nodeTemplates(node))
        yield { segment: null, source, at: [...path.split("."), field] };
  }
  for (const [name, action] of Object.entries(config.actions))
    for (const [field, source] of actionTemplates(action))
      yield {
        segment: null,
        source,
        at: ["actions", name, ...field.split(".")],
      };
  for (const { at, rule } of rules) yield { segment: null, source: rule, at };
}

export const parseIssue = (
  at: readonly string[],
  e: unknown,
): TemplateIssue => ({
  at,
  message: `Template parse error in ${at.join(".")}: ${messageOf(e)}`,
});

// One helper scope a config's templates parse in: the bodies a parse in it
// depends on besides its text, outermost first, and the scope compiled from
// them on first ask (throwing as compileHelpers does).
export interface ScopeBodies {
  readonly bodies: ReadonlyArray<Readonly<Record<string, string>>>;
  readonly compile: () => HelperScope;
}

// What one fold of the sites does with a scope: open it, throwing when its
// bodies do not compile, and parse a text in it, throwing when it does not.
export interface SiteFold<S> {
  open(scope: ScopeBodies): S;
  parse(scope: S, source: string): void;
}

// An opened scope and every text that parsed in it.
export interface FoldedScope<S> {
  readonly state: S;
  readonly sources: ReadonlySet<string>;
}

export type FoldedSites<S> =
  | {
      readonly kind: "folded";
      // Every segment's scope by name (one without partials is the shared
      // scope), and the shared scope under null.
      readonly scopes: ReadonlyMap<string | null, FoldedScope<S>>;
    }
  | { readonly kind: "failed"; readonly issues: readonly TemplateIssue[] };

const once = <V>(make: () => V): (() => V) => {
  let made: { readonly value: V } | undefined;
  return () => (made ??= { value: make() }).value;
};

/**
 * Fold every template the build compiles through `fold`: the helpers as one
 * scope, each segment's partials as a scope over them, and every template
 * site once per distinct text in its scope. Returns the scopes, or the issue
 * of every scope and template that fails, each at its config path.
 *
 * [LAW:single-enforcer] The one owner of which scope a template parses in and
 * how a failure is reported. The build's compile and the load's judgement are
 * both folds over it, so they reach one verdict by construction.
 */
export function foldSites<S>(
  input: TemplateInput,
  fold: SiteFold<S>,
): FoldedSites<S> {
  const { config } = input;
  const issues: TemplateIssue[] = [];
  const helpers = once(() => compileHelpers(config.helpers, "helpers"));
  // [LAW:no-silent-failure] A helper set that fails parses nothing over it:
  // every template could reach any helper, so none is judged over a scope
  // that is missing some.
  let shared: { state: S; sources: Set<string> };
  try {
    shared = {
      state: fold.open({ bodies: [config.helpers], compile: helpers }),
      sources: new Set(),
    };
  } catch (e) {
    return {
      kind: "failed",
      issues: [{ at: ["helpers"], message: messageOf(e) }],
    };
  }
  const scopes = new Map<string | null, { state: S; sources: Set<string> }>([
    [null, shared],
  ]);
  for (const [name, seg] of Object.entries(config.segments)) {
    if (!ownsPartials(seg)) {
      scopes.set(name, shared);
      continue;
    }
    const at = ["segments", name, "partials"];
    // [LAW:one-source-of-truth] A segment's partials chain onto the helpers,
    // never the reverse, so no other segment's templates can reach them.
    const compile = once(() =>
      compileHelpers(seg.partials, at.join("."), helpers()),
    );
    try {
      scopes.set(name, {
        state: fold.open({ bodies: [config.helpers, seg.partials], compile }),
        sources: new Set(),
      });
    } catch (e) {
      issues.push({ at, message: messageOf(e) });
    }
  }
  for (const { segment, source, at } of templateSites(input)) {
    const scope = scopes.get(segment);
    // A segment whose partials failed is reported once, above.
    if (scope === undefined || scope.sources.has(source)) continue;
    try {
      fold.parse(scope.state, source);
      scope.sources.add(source);
    } catch (e) {
      issues.push(parseIssue(at, e));
    }
  }
  return issues.length > 0
    ? { kind: "failed", issues }
    : { kind: "folded", scopes };
}

/**
 * Parse every template the build compiles with `engine`, as foldSites walks
 * them. Returns the parsed table, or the issue of every template that does
 * not parse, each at its config path.
 *
 * The build runs it with the bar's engine and looks every template up from it,
 * so it has no parser of its own to reach for. A parsed template is bound to
 * the engine that parsed it, so the load's judgement (judgeTemplates) cannot
 * hand the build its parses; it folds the same sites and scopes, and reaches
 * the same verdict because parsing looks no function up. A template variable
 * is not among them: it declares through the source registry, and one that
 * does not parse fails alone, as an advisory.
 */
export function compileTemplates<T>(
  engine: Engine<T>,
  input: TemplateInput,
): CompiledTemplates<T> {
  const sources = new Map<Template<T>, string>();
  // Parsed once per distinct text in a scope: a parsed template holds no
  // evaluation state, so sharing one is sharing its AST.
  const folded = foldSites(input, {
    open: ({ compile }) => ({
      helpers: compile(),
      parsed: new Map<string, Template<T>>(),
    }),
    parse: ({ helpers, parsed }, source) => {
      const template = parseInScope(engine, source, helpers);
      parsed.set(source, template);
      sources.set(template, source);
    },
  });
  if (folded.kind === "failed") return folded;
  const scopeOf = (segment: string | null) => {
    const scope = folded.scopes.get(segment);
    // [LAW:no-silent-failure] A defect of the build, as a source is.
    if (scope === undefined)
      throw new Error(`the compile stage parsed no segment "${segment}"`);
    return scope.state;
  };
  const shared = scopeOf(null);
  const lookup = (parsed: ReadonlyMap<string, Template<T>>, source: string) => {
    const template = parsed.get(source);
    // [LAW:no-silent-failure] A defect of the build, not of the config: the
    // stage parsed every template the config holds.
    if (template === undefined)
      throw new Error(
        `the compile stage parsed no template ${JSON.stringify(source)}`,
      );
    return template;
  };
  return {
    kind: "compiled",
    table: {
      helpers: shared.helpers,
      shared: (source) => lookup(shared.parsed, source),
      segment: (name, source) => lookup(scopeOf(name).parsed, source),
      sources,
    },
  };
}
