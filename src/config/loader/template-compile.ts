// [LAW:single-enforcer] The build compiles every template a config renders,
// and a build that throws fails the whole bar naming no file. So the loader
// parses each template the chain's files author as the compile will parse it
// (its syntax, and each `include` resolving in its scope), and a template that
// would not compile is an issue of the file that wrote it, which the chain
// then leaves out like any other broken file. In two stages, because every
// other template parses in the scope the helpers and partials define.

import { actionTemplates } from "../action.js";
import { disclosureGate } from "../disclosure.js";
import {
  walkNodePaths,
  type DslConfig,
  type LayoutNode,
  type RawDslConfig,
} from "../dsl-types.js";
import { presetNames, presetRoot } from "../presets.js";
import { findKeyLine } from "./diagnostics.js";
import { SEGMENT_TEMPLATE_FIELDS } from "./plugins.js";
import { authoredRules } from "./projections.js";
import { SYNTAX_ENGINE } from "./syntax-engine.js";
import {
  compileHelpers,
  defineSource,
  isTemplateParseFailure,
  parseInScope,
  sharedHelpers,
  templateParseMessage,
  TemplateScopeError,
  type HelperScope,
} from "./template-scope.js";
import type { ValidateCtx } from "./validate-core.js";

// Each helper and each segment partial the files author parses on its own,
// as the define the compile makes of it.
export function checkDefinesParse(
  ctx: ValidateCtx,
  merged: DslConfig,
  authored: readonly RawDslConfig[],
): void {
  for (const [name, body] of authoredIn(merged.helpers, authored, "helpers"))
    parses(ctx, `helpers.${name}`, () => defineOf(name, body));
  for (const [name, seg] of authoredIn(merged.segments, authored, "segments"))
    for (const [partial, body] of Object.entries(seg.partials ?? {}))
      parses(ctx, `segments.${name}.partials.${partial}`, () =>
        defineOf(partial, body),
      );
}

// [LAW:one-source-of-truth] Every template the build parses from a config,
// with the scope it parses in (`segment`: its partials over the helpers;
// null: the helpers alone) and the declaration a file authors it under, where
// it has one. A contract test compiles configs and holds the build's parses to
// this list, so a template field the build gains and this misses fails there,
// not as a build that throws naming no file. A variable's template is not a
// site: the build declares each variable apart, and one that does not parse is
// that variable's advisory, never a throw.
export interface TemplateSite {
  readonly path: string;
  readonly src: string;
  readonly segment: string | null;
  readonly owner: {
    readonly section: "segments" | "actions";
    readonly name: string;
  } | null;
}

export function* templateSites(config: DslConfig): Generator<TemplateSite> {
  for (const [name, seg] of Object.entries(config.segments))
    for (const field of SEGMENT_TEMPLATE_FIELDS) {
      const src = seg[field];
      if (src !== undefined)
        yield {
          path: `segments.${name}.${field}`,
          src,
          segment: name,
          owner: { section: "segments", name },
        };
    }
  for (const [name, action] of Object.entries(config.actions))
    for (const [field, src] of actionTemplates(action))
      yield {
        path: `actions.${name}.${field}`,
        src,
        segment: null,
        owner: { section: "actions", name },
      };
  for (const { at, rule } of authoredRules(config))
    yield { path: at.join("."), src: rule, segment: null, owner: null };
  for (const preset of presetNames(config.presets)) {
    const { node, path } = presetRoot(config, preset);
    for (const [child, at] of walkNodePaths(node, path))
      yield* nodeSites(child, at);
  }
}

// A layout node's own templates: its `when`, and a placement's synthesized
// openness gate, lead and trail.
function* nodeSites(node: LayoutNode, at: string): Generator<TemplateSite> {
  const site = (field: string, src: string): TemplateSite => ({
    path: `${at}.${field}`,
    src,
    segment: null,
    owner: null,
  });
  if (node.when !== undefined) yield site("when", node.when);
  if (node.kind !== "segment") return;
  if (node.opens !== undefined)
    yield site("opens", disclosureGate(node.opens.ref));
  if (node.lead !== undefined) yield site("lead", node.lead);
  if (node.trail !== undefined) yield site("trail", node.trail);
}

// Every site the files author, parsed as the compile will parse it. The
// bundled default's and the plugins' own templates are proven where they load,
// so a site under a declaration only they write is not parsed again.
export function checkTemplatesCompile(
  ctx: ValidateCtx,
  merged: DslConfig,
  authored: readonly RawDslConfig[],
): void {
  // The helpers compile as one set, where a define one helper's body makes
  // can collide with another helper's name: that is the set's issue, and no
  // template has a scope to parse in.
  const helpers = parses(ctx, "helpers", () => sharedHelpers(merged.helpers));
  if (helpers === undefined) return;
  const names = {
    segments: new Set(
      authored.flatMap((raw) => Object.keys(raw.segments ?? {})),
    ),
    actions: new Set(authored.flatMap((raw) => Object.keys(raw.actions ?? {}))),
  };
  // A segment's partials over the helpers, compiled once per segment; one
  // that declares none parses in an empty set of its own. Partials that do
  // not compile together are the segment's issue, and its fields have no
  // scope to parse in.
  const scopes = new Map<string, HelperScope | undefined>();
  const scopeOf = (segment: string | null): HelperScope | undefined => {
    if (segment === null) return helpers;
    if (!scopes.has(segment))
      scopes.set(
        segment,
        parses(ctx, `segments.${segment}.partials`, () =>
          compileHelpers(
            merged.segments[segment]!.partials ?? {},
            `segments.${segment}.partials`,
            helpers,
          ),
        ),
      );
    return scopes.get(segment);
  };
  for (const site of templateSites(merged)) {
    if (site.owner !== null && !names[site.owner.section].has(site.owner.name))
      continue;
    const scope = scopeOf(site.segment);
    if (scope !== undefined)
      parses(ctx, site.path, () =>
        parseInScope(SYNTAX_ENGINE, site.src, scope),
      );
  }
}

// The entries of a merged section that any of the files writes.
function authoredIn<T>(
  merged: Readonly<Record<string, T>>,
  authored: readonly RawDslConfig[],
  section: "helpers" | "segments" | "actions",
): ReadonlyArray<readonly [string, T]> {
  const names = new Set(
    authored.flatMap((raw) => Object.keys(raw[section] ?? {})),
  );
  return Object.entries(merged).filter(([name]) => names.has(name));
}

function defineOf(name: string, body: string): unknown {
  return SYNTAX_ENGINE.parse(defineSource(name, body));
}

// [LAW:no-silent-failure] Only a template that does not compile is the
// file's issue; anything else thrown here is a defect and propagates.
function parses<T>(
  ctx: ValidateCtx,
  path: string,
  parse: () => T,
): T | undefined {
  try {
    return parse();
  } catch (e) {
    if (!isTemplateParseFailure(e)) throw e;
    const [at, reason] =
      e instanceof TemplateScopeError
        ? [e.at ?? path, e.reason]
        : [path, e.message];
    ctx.issues.push({
      path: at,
      message: templateParseMessage(at, reason),
      line: findKeyLine(ctx.source, at.split(".")),
    });
    return undefined;
  }
}
