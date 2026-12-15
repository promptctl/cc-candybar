import type { ValidatedConfig } from "../dsl-types.js";
import {
  messageOf,
  ownsPartials,
  parseIssue,
  templateSites,
  type TemplateIssue,
} from "./compile-templates.js";
import { authoredRules } from "./projections.js";
import { SYNTAX_ENGINE } from "./syntax-engine.js";
import {
  compileHelpers,
  type HelperScope,
  parseInScope,
} from "./template-scope.js";

// The texts that parse in one helper scope, as one judged config holds them.
type Passed = Set<string>;

// [LAW:no-shared-mutable-globals] The one owner of the verdicts the loads now
// alive hold, by the scope they were judged in. A template's verdict is a
// function of its text and its scope's bodies alone, and a write judges its
// chain several times over (the renderer's proof before and after, the
// host's landing before and after, the reload), each time over the same
// bundled templates; a text a live config already passed in an identical
// scope is not parsed again. Held weakly: each judged config holds the texts
// of its own templates (strings it already holds), so a verdict lives exactly
// as long as a config that judged it, and nothing a load parsed outlives it.
const live = new Map<string, Array<WeakRef<Passed>>>();
const forget = new FinalizationRegistry<string>((key) => {
  const refs = live.get(key)?.filter((ref) => ref.deref() !== undefined);
  if (refs === undefined || refs.length > 0) live.set(key, refs ?? []);
  else live.delete(key);
});
const held = new WeakMap<ValidatedConfig, readonly Passed[]>();

const passedLive = (key: string): readonly Passed[] =>
  (live.get(key) ?? []).flatMap((ref) => ref.deref() ?? []);

// The scope's bodies themselves are its key: exact, so two scopes never share
// verdicts, and portable, since this module runs in the renderer bundle. A key
// lives only while a config holding those same bodies does.
const keyOf = (...bodies: ReadonlyArray<Readonly<Record<string, string>>>) =>
  JSON.stringify(bodies.map((b) => Object.entries(b)));

// One scope of the judgement: its key, what live configs passed in it, and
// its parsed helpers, compiled only when a text misses.
interface Scope {
  readonly key: string;
  readonly known: readonly Passed[];
  readonly passed: Passed;
  readonly helpers: () => HelperScope;
}

function scopeOver(key: string, compile: () => HelperScope): Scope {
  let helpers: HelperScope | undefined;
  return {
    key,
    known: passedLive(key),
    passed: new Set(),
    helpers: () => (helpers ??= compile()),
  };
}

/**
 * Whether every template the build compiles from `config` parses: the issue
 * of each that does not, at its config path, or none.
 *
 * [LAW:single-enforcer] The load's one judge of the templates, over the very
 * sites and scopes the build compiles (compile-templates.ts), with the
 * parse-only engine: parsing looks no function up, so the build's engine
 * reaches the same verdict. A config judged sound holds its verdicts, which
 * later judgements in an identical scope read instead of parsing again.
 */
export function judgeTemplates(
  config: ValidatedConfig,
): readonly TemplateIssue[] {
  // [LAW:one-source-of-truth] The helpers the parse walks are a copy, because
  // the walks it follows helper calls through are memoized under the helpers
  // object (refs.ts) and would otherwise live as long as the config does.
  const bodies = { ...config.helpers };
  const helpersKey = keyOf(bodies);
  const shared = scopeOver(helpersKey, () => compileHelpers(bodies, "helpers"));
  // [LAW:no-silent-failure] A helper set that fails parses nothing over it.
  // One a live config passed in is the same text, so it compiles.
  if (shared.known.length === 0) {
    try {
      shared.helpers();
    } catch (e) {
      return [{ at: ["helpers"], message: messageOf(e) }];
    }
  }
  const issues: TemplateIssue[] = [];
  const scopes = new Map<string | null, Scope>([[null, shared]]);
  for (const [name, seg] of Object.entries(config.segments)) {
    if (!ownsPartials(seg)) continue;
    const at = ["segments", name, "partials"];
    const scope = scopeOver(keyOf(bodies, seg.partials), () =>
      compileHelpers(seg.partials, at.join("."), shared.helpers()),
    );
    if (scope.known.length === 0) {
      try {
        scope.helpers();
      } catch (e) {
        issues.push({ at, message: messageOf(e) });
        continue;
      }
    }
    scopes.set(name, scope);
  }
  for (const { segment, source, at } of templateSites({
    config,
    rules: authoredRules(config),
  })) {
    const scope = scopes.get(segment);
    // A segment whose partials failed is reported once, above.
    if (scope === undefined || scope.passed.has(source)) continue;
    if (!scope.known.some((passed) => passed.has(source))) {
      try {
        parseInScope(SYNTAX_ENGINE, source, scope.helpers());
      } catch (e) {
        issues.push(parseIssue(at, e));
        continue;
      }
    }
    scope.passed.add(source);
  }
  if (issues.length > 0) return issues;
  const passed = [...scopes.values()];
  held.set(
    config,
    passed.map((s) => s.passed),
  );
  for (const scope of passed) {
    live.set(scope.key, [
      ...(live.get(scope.key) ?? []).filter((ref) => ref.deref() !== undefined),
      new WeakRef(scope.passed),
    ]);
    forget.register(scope.passed, scope.key);
  }
  return [];
}
