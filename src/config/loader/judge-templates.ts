import type { ValidatedConfig } from "../dsl-types.js";
import { foldSites, type TemplateIssue } from "./compile-templates.js";
import { authoredRules } from "./projections.js";
import { SYNTAX_ENGINE } from "./syntax-engine.js";
import { parseInScope } from "./template-scope.js";

// The texts that parse in one helper scope, as one judged config holds them.
type Passed = ReadonlySet<string>;

// [LAW:no-shared-mutable-globals] The one owner of the verdicts the loads now
// alive hold, by the scope they were judged in. A template's verdict is a
// function of its text and its scope's bodies alone, and a write judges its
// chain several times over, in the renderer and in the host (the proof before
// and after, the landing before and after, the reload), each time over the
// same bundled templates; a text a live config already passed in an identical
// scope is not parsed again. Held weakly: each judged config holds the texts
// of its own templates (strings it already holds), so a verdict lives exactly
// as long as a config that judged it, and nothing a load parsed outlives it.
const live = new Map<string, Array<WeakRef<Passed>>>();
const alive = (key: string) =>
  (live.get(key) ?? []).filter((ref) => ref.deref() !== undefined);
const forget = new FinalizationRegistry<string>((key) => {
  const refs = alive(key);
  if (refs.length > 0) live.set(key, refs);
  else live.delete(key);
});
const held = new WeakMap<ValidatedConfig, readonly Passed[]>();

// [LAW:nothing-unseen] How much of the judging this process has done reused a
// live verdict, so a key that stops matching shows as parses, not as nothing.
// They depend on which configs are alive, so no replayed line may carry them:
// a recording's diagnostics must reproduce in a fresh renderer.
const counts = { parsed: 0, reused: 0 };

/** The judge's work since the process started, and the scopes it holds. */
export const templateJudgement = () => ({ ...counts, scopes: live.size });

// The scope's bodies themselves are its key: exact, so two scopes never share
// verdicts, and portable, since this module runs in the renderer bundle. A key
// lives only while a config holding those same bodies does.
const keyOf = (bodies: ReadonlyArray<Readonly<Record<string, string>>>) =>
  JSON.stringify(bodies.map((b) => Object.entries(b)));

/**
 * Whether every template the build compiles from `config` parses: the issue
 * of each that does not, at its config path, or none.
 *
 * The build's own fold (compileTemplates) over the same sites and scopes
 * (foldSites), with the parse-only engine: parsing looks no function up, so
 * the build's engine reaches the same verdict. A config judged sound holds
 * its verdicts, which later judgements in an identical scope read instead of
 * parsing again.
 */
export function judgeTemplates(
  config: ValidatedConfig,
): readonly TemplateIssue[] {
  // The parse walks a copy of the helpers, because the walks it follows
  // helper calls through are memoized under the helpers object (refs.ts), and
  // the bundled default's helpers live as long as the process does.
  const helpers = { ...config.helpers };
  const folded = foldSites(
    { config: { ...config, helpers }, rules: authoredRules(config) },
    {
      // A scope a live config passed in holds those very bodies, which
      // compiled; one no live config holds compiles before any text in it.
      open: ({ bodies, compile }) => {
        const key = keyOf(bodies);
        const known = alive(key).flatMap((ref) => ref.deref() ?? []);
        if (known.length === 0) compile();
        return { key, known, helpers: compile };
      },
      parse: ({ known, helpers }, source) => {
        if (known.some((passed) => passed.has(source))) {
          counts.reused++;
          return;
        }
        counts.parsed++;
        parseInScope(SYNTAX_ENGINE, source, helpers());
      },
    },
  );
  if (folded.kind === "failed") return folded.issues;
  const scopes = [...new Set(folded.scopes.values())];
  held.set(
    config,
    scopes.map((s) => s.sources),
  );
  for (const { state, sources } of scopes) {
    live.set(state.key, [...alive(state.key), new WeakRef(sources)]);
    forget.register(sources, state.key);
  }
  return [];
}
