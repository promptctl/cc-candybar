import {
  Defines,
  ParseError,
  type Engine,
  type Template,
} from "@promptctl/go-template-js";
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

// [LAW:types-are-the-program] What a template that does not compile throws:
// the engine's own ParseError, or this one where the scope a template parses
// in refuses it (a define that does not compile, an include nothing defines).
// A check that judges an author's templates catches exactly these, so any
// other throw stays a defect.
// `at` names the define that refused, where the refusal is one.
export class TemplateScopeError extends Error {
  constructor(
    readonly reason: string,
    readonly at?: string,
    options?: ErrorOptions,
  ) {
    super(
      at === undefined ? reason : templateParseMessage(at, reason),
      options,
    );
    this.name = "TemplateScopeError";
  }
}

// [LAW:one-source-of-truth] The one spelling of a template that does not
// compile, wherever it is reported.
export function templateParseMessage(at: string, reason: string): string {
  return `Template parse error in ${at}: ${reason}`;
}

export function isTemplateParseFailure(
  e: unknown,
): e is ParseError | TemplateScopeError {
  return e instanceof ParseError || e instanceof TemplateScopeError;
}

// [LAW:one-source-of-truth] The one spelling of a helper or partial as the
// define the compile makes of it.
export function defineSource(name: string, body: string): string {
  return `{{ define "${name}" }}${body}{{ end }}`;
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
      const parsed = SYNTAX_ENGINE.parse(defineSource(name, body), defines);
      defines = parsed.defines();
      const names = literalIncludes(parsed);
      if (names.length)
        includes.set(name, { path: `${errorPath}.${name}`, names });
    } catch (e) {
      if (!(e instanceof ParseError)) throw e;
      throw new TemplateScopeError(e.message, `${errorPath}.${name}`, {
        cause: e,
      });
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
        throw new TemplateScopeError(
          `include: template "${name}" is not defined${via}`,
        );
    }
  };
  check(literalIncludes(parsed), "");
  if (scope?.literalIncludes.size) {
    // [LAW:single-enforcer] A computed name can enter any private partial.
    // Follow its literal calls in the same invocation scope as the entry body.
    const candidates = includesComputedName(src, scope.bodies)
      ? scope.localNames
      : [];
    for (const name of templateHelperCalls(src, scope.bodies, candidates)) {
      const called = scope.literalIncludes.get(name);
      if (called) check(called.names, ` in ${called.path}`);
    }
  }
  return parsed;
}
