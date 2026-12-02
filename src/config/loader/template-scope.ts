import { Defines, type Engine, type Template } from "@promptctl/go-template-js";
import { SYNTAX_ENGINE } from "./syntax-engine.js";
import { includesComputedName, templateHelperCalls } from "./refs.js";

export interface HelperScope {
  readonly defines: Defines;
  readonly bodies: Readonly<Record<string, string>>;
  readonly localNames: readonly string[];
  readonly literalIncludes: ReadonlyMap<
    string,
    { path: string; names: readonly string[] }
  >;
}

function literalIncludes<T>(template: Template<T>): string[] {
  return template
    .referencedCalls()
    .flatMap((call) =>
      call.name === "include" && typeof call.args[0] === "string"
        ? [call.args[0]]
        : [],
    );
}

export function compileHelpers(
  bodies: Readonly<Record<string, string>>,
  errorPath: string,
  inherit?: HelperScope,
): HelperScope {
  let defines = inherit?.defines ?? Defines.EMPTY;
  const includes = new Map(inherit?.literalIncludes);
  for (const [name, body] of Object.entries(bodies)) {
    try {
      const parsed = SYNTAX_ENGINE.parse(
        `{{ define "${name}" }}${body}{{ end }}`,
        defines,
      );
      defines = parsed.defines();
      const names = literalIncludes(parsed);
      if (names.length)
        includes.set(name, { path: `${errorPath}.${name}`, names });
    } catch (e) {
      throw new Error(
        `Template parse error in ${errorPath}.${name}: ${(e as Error).message}`,
        { cause: e },
      );
    }
  }
  return {
    defines,
    localNames: inherit ? Object.keys(bodies) : [],
    bodies: inherit ? { ...inherit.bodies, ...bodies } : bodies,
    literalIncludes: includes,
  };
}

// Configs and their helper maps are immutable. A directory and its views
// inherit the same parsed definitions, while retaining their own evaluators.
const sharedScopes = new WeakMap<object, HelperScope>();
export function sharedHelpers(
  bodies: Readonly<Record<string, string>>,
): HelperScope {
  const known = sharedScopes.get(bodies);
  if (known) return known;
  const scope = compileHelpers(bodies, "helpers");
  sharedScopes.set(bodies, scope);
  return scope;
}

export function parseInScope<T>(
  engine: Engine<T>,
  src: string,
  scope?: HelperScope,
): Template<T> {
  const parsed = engine.parse(src, scope?.defines);
  // Check in the scope of the invocation. A shared helper can include a
  // segment-local partial or a define declared later in the shared set.
  const defines = parsed.defines();
  const check = (names: readonly string[], via: string) => {
    for (const name of names) {
      if (!defines.has(name))
        throw new Error(`include: template "${name}" is not defined${via}`);
    }
  };
  check(literalIncludes(parsed), "");
  if (scope?.literalIncludes.size) {
    const names = templateHelperCalls(src, scope.bodies);
    // A computed selector can reach any of this segment's private pieces.
    // A shared helper may require a slot provided only in another segment.
    const reachable = includesComputedName(src, scope.bodies)
      ? new Set([...names, ...scope.localNames])
      : names;
    for (const name of reachable) {
      const called = scope.literalIncludes.get(name);
      if (called) check(called.names, ` in ${called.path}`);
    }
  }
  return parsed;
}
