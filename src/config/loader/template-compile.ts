// [LAW:single-enforcer] The build compiles every template a config renders,
// and a build that throws fails the whole bar naming no file. So the loader
// parses each template the chain's files author as the compile will parse it
// (its syntax, and each `include` resolving in its scope), and a template that
// would not compile is an issue of the file that wrote it, which the chain
// then leaves out like any other broken file. In two stages, because every
// other template parses in the scope the helpers and partials define.

import { actionTemplates } from "../action.js";
import {
  walkNodePaths,
  type DslConfig,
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

// Every other template the compile parses from what the files author, in the
// scope it parses it in: a segment's fields in its partials over the helpers;
// an action's text, a globals rule and a layout node's `when` in the helpers.
// The bundled default's and the plugins' own templates are proven where they
// load, so only the names a file authors are parsed again here.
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
  const inScope = (path: string, src: string, scope: HelperScope): void => {
    parses(ctx, path, () => parseInScope(SYNTAX_ENGINE, src, scope));
  };
  for (const [name, seg] of authoredIn(merged.segments, authored, "segments")) {
    // A segment's partials over the helpers; one that declares none parses
    // in an empty set of its own. Partials that do not compile together are
    // the segment's issue, and its fields have no scope to parse in.
    const scope = parses(ctx, `segments.${name}.partials`, () =>
      compileHelpers(seg.partials ?? {}, `segments.${name}.partials`, helpers),
    );
    for (const field of SEGMENT_TEMPLATE_FIELDS) {
      const src = seg[field];
      if (src !== undefined && scope !== undefined)
        inScope(`segments.${name}.${field}`, src, scope);
    }
  }
  for (const [name, action] of authoredIn(merged.actions, authored, "actions"))
    for (const [field, src] of actionTemplates(action))
      inScope(`actions.${name}.${field}`, src, helpers);
  for (const { at, rule } of authoredRules(merged))
    inScope(at.join("."), rule, helpers);
  for (const preset of presetNames(merged.presets)) {
    const { node, path } = presetRoot(merged, preset);
    for (const [child, at] of walkNodePaths(node, path))
      if (child.when !== undefined) inScope(`${at}.when`, child.when, helpers);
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
