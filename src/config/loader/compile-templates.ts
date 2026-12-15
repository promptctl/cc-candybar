import type { Engine, Template } from "@promptctl/go-template-js";
import type { ResolvedActionDecl } from "../action.js";
import { disclosureGate } from "../disclosure.js";
import type {
  DslConfig,
  LayoutNode,
  PresetDecl,
  SegmentDecl,
} from "../dsl-types.js";
import { walkNodePaths } from "../dsl-types.js";
import { presetNames, presetRoot } from "../presets.js";
import type { ConfigIssue } from "./diagnostics.js";
import { SEGMENT_TEMPLATE_FIELDS } from "./plugins.js";
import { type AuthoredRule, authoredRules } from "./projections.js";
import type { ValidatedConfig } from "../dsl-types.js";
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

// [LAW:one-source-of-truth] What a validated config's load judges its
// templates from: the templates it holds and the rules of its globals. The
// helpers are a copy, because the walks a parse follows helper calls through
// are memoized under the helpers object (refs.ts) and would otherwise live as
// long as the config does; a load's judgement holds nothing past the load.
// The build compiles from the commit-age helpers instead (commit-age.ts),
// which only swap in a faster equivalent of bundled bodies.
export function templateInputOf(config: ValidatedConfig): TemplateInput {
  return {
    config: { ...config, helpers: { ...config.helpers } },
    rules: authoredRules(config),
  };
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
  | { readonly kind: "failed"; readonly issues: readonly ConfigIssue[] };

// [LAW:single-enforcer] The text of an action the build evaluates: what a click
// copies, opens, runs (each argument and each environment value) or the preset
// it deletes. The build compiles each from the table, so an action field that
// holds a template and is missing here is a lookup the build cannot make.
export function actionTemplates(action: ResolvedActionDecl): readonly string[] {
  if ("copy" in action) return [action.copy];
  if ("open" in action) return [action.open];
  if ("run" in action) return [...action.run, ...Object.values(action.env)];
  if ("preset" in action && action.preset === "delete") return [action.name];
  return [];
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

const parseIssue = (path: string, e: unknown): ConfigIssue => ({
  path,
  message: `Template parse error in ${path}: ${e instanceof Error ? e.message : String(e)}`,
});

/**
 * Parse every template a config holds with `engine`: the helpers as one set,
 * each segment's partials over them, every segment field, every node template
 * of every preset's tree, every action's text and every globals rule. Returns
 * the parsed table, or the issue of every template that does not parse, each
 * at its config path.
 *
 * [LAW:single-enforcer] The one judge of whether a config's templates build.
 * The loader runs it over the config it validates, with the parse-only engine,
 * and refuses the file it fails; the build runs it with the bar's engine and
 * looks every template up from it, so it has no parser of its own to reach
 * for. Parsing looks no function up, so the two engines reach one verdict.
 */
export function compileTemplates<T>(
  engine: Engine<T>,
  { config, rules }: TemplateInput,
): CompiledTemplates<T> {
  const issues: ConfigIssue[] = [];
  const sources = new Map<Template<T>, string>();
  // [LAW:no-silent-failure] A helper set that fails parses nothing over it:
  // every template could reach any helper, so none is judged over a scope
  // that is missing some. Parsed for this run alone, never from the cache
  // keyed by the helpers object: a load's judgement would otherwise keep a
  // parsed helper set alive for as long as its config lives.
  let helpers: HelperScope;
  try {
    helpers = compileHelpers(config.helpers, "helpers");
  } catch (e) {
    return { kind: "failed", issues: [issueOf("helpers", e)] };
  }
  // Parsed once per distinct text in a scope: a parsed template holds no
  // evaluation state, so sharing one is sharing its AST.
  const scoped = (scope: HelperScope) => {
    const parsed = new Map<string, Template<T>>();
    return {
      parsed,
      parse(source: string, path: string): void {
        if (parsed.has(source)) return;
        try {
          const template = parseInScope(engine, source, scope);
          parsed.set(source, template);
          sources.set(template, source);
        } catch (e) {
          issues.push(parseIssue(path, e));
        }
      },
    };
  };
  const shared = scoped(helpers);
  const segments = new Map<string, Map<string, Template<T>>>();
  for (const [name, seg] of Object.entries(config.segments)) {
    const path = `segments.${name}`;
    // [LAW:one-source-of-truth] A segment's partials chain onto the helpers,
    // never the reverse, so no other segment's templates can reach them.
    let scope = shared;
    if (ownsPartials(seg)) {
      try {
        scope = scoped(
          compileHelpers(seg.partials, `${path}.partials`, helpers),
        );
      } catch (e) {
        issues.push(issueOf(`${path}.partials`, e));
        continue;
      }
    }
    segments.set(name, scope.parsed);
    for (const field of SEGMENT_TEMPLATE_FIELDS) {
      const source = seg[field];
      if (source !== undefined) scope.parse(source, `${path}.${field}`);
    }
  }
  for (const name of presetNames(config.presets)) {
    const { node: root, path: rootPath } = presetRoot(config, name);
    for (const [node, path] of walkNodePaths(root, rootPath))
      for (const [field, source] of nodeTemplates(node))
        shared.parse(source, `${path}.${field}`);
  }
  for (const [name, action] of Object.entries(config.actions))
    for (const source of actionTemplates(action))
      shared.parse(source, `actions.${name}`);
  for (const { at, rule } of rules) shared.parse(rule, at.join("."));

  if (issues.length > 0) return { kind: "failed", issues };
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
      helpers,
      shared: (source) => lookup(shared.parsed, source),
      segment: (name, source) => lookup(segments.get(name)!, source),
      sources,
    },
  };
}

// A helper set's own error already names the helper it is in.
const issueOf = (path: string, e: unknown): ConfigIssue => ({
  path,
  message: e instanceof Error ? e.message : String(e),
});
