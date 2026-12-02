import tsparser from "@typescript-eslint/parser";
import globals from "globals";
import { CODE_GLOB, JS_GLOB, LIB_FILES, TEST_ROOTS } from "./scripts/import-zones.mjs";
import { zonesPlugin } from "./eslint.config.mjs";

// [LAW:effects-at-boundaries] [LAW:no-shared-mutable-globals] A test states the
// machine it runs on by handing src a Host (scripts/lib/host.ts `hostOf`), and
// never by writing `process.env`: the environment is one ambient value per
// worker, so a write is a fixture every later test in the file inherits.
//
// This config holds the suite's effect rules and nothing else, because the test
// tree is not under the src lint (formatting, imports). `pnpm lint` runs it
// beside the src config, over the suite and the code it shares with the tools
// (scripts/lib/), which runs in every worker that imports it.
//
// The writes that remain are the ones that isolate or feed what a run spawns:
//   - the setup files, which isolate the worker from the host;
//   - the in-worker harness, which places a daemon's env (deleted by
//     candybar-testing-ihvy ticket 35);
//   - PATH, for the stubs a test puts ahead of a real program (deleted by
//     tickets 16 and 17, which give those programs a port).
const WRITE_MESSAGE =
  "Hand src a Host (hostOf) instead of writing process.env. [LAW:effects-at-boundaries]";

export const ENV_WRITES = [
  // process.env.X = v, process.env[k] = v, process.env = v
  `AssignmentExpression[left.object.object.name='process'][left.object.property.name='env']:not([left.property.name='PATH'])`,
  `AssignmentExpression[left.object.name='process'][left.property.name='env']`,
  // delete process.env.X
  `UnaryExpression[operator='delete'] > MemberExpression[object.object.name='process'][object.property.name='env']:not([property.name='PATH'])`,
  // Object.assign(process.env, ...)
  "CallExpression[callee.object.name='Object'][callee.property.name='assign'][arguments.0.object.name='process'][arguments.0.property.name='env']",
].map((selector) => ({ selector, message: WRITE_MESSAGE }));

// [LAW:effects-at-boundaries] [LAW:single-enforcer] A test that is not testing
// the launcher's adapter does not start a real program: it scripts its programs
// on a fake (scripts/lib/draw-fixtures/fake-launcher.ts) and holds a clock. The machine's
// launcher is imported only by the adapter tiers (integration, the launcher's
// own tests, the process tier), by the harness that builds it, and by the files
// below. Each exception is owned by the ticket that gives its program a port or
// a script; the list may shrink and no file joins it.
//   the repository tools   candybar-testing-ihvy.31f, candybar-testing-ihvy.xp7
//   tmux                   candybar-testing-ihvy.dcv
//   shell sources, verbs, jobs, ps   candybar-testing-ihvy.fvw.1dl
const REAL_LAUNCHER_ADAPTERS = [
  "scripts/lib/daemon/process.ts",
  "test/integration/proc/**",
  "test/integration/process/**",
  "test/integration/package-shim.test.ts",
  "test/integration/tmux-source-edge.test.ts",
  "test/integration/system-probe.test.ts",
  "test/contract/system-probe.test.ts",
  "test/contract/system-spawner.test.ts",
  "test/helpers/host.ts",
  "test/global-teardown.ts",
  "test/helpers/old-release.ts",
  "test/helpers/launcher-fixtures/**",
  "test/helpers/daemon-pool.ts",
  "test/integration/daemon-pool.test.ts",
];
const REAL_LAUNCHER_EXCEPTIONS = [
  // the repository tools
  "test/integration/git-root-ascent.test.ts",
  "test/integration/git-service-outcomes.test.ts",
  "test/integration/git-spawn-budget.test.ts",
  "test/integration/git-stash-count.test.ts",
  "test/integration/git-worktree.test.ts",
  "test/integration/daemon-watchers.test.ts",
  "test/doctor-segment-data.test.ts",
  // tmux
  "test/integration/claude-input.test.ts",
  "test/integration/click-order.test.ts",
  "test/integration/segments-tmux-cache.test.ts",
  "test/integration/lane-edge-bar-pane.process.test.ts",
  // shell sources, verbs, jobs, ps
  "test/integration/click-launch.test.ts",
  "test/integration/daemon-process-fingerprint.test.ts",
  "test/integration/derived-payload.test.ts",
  "test/journal-turns.test.ts",
  "test/unit/memory-report.test.ts",
  "test/integration/plugin-sources.test.ts",
  "test/integration/plugins.test.ts",
  "test/integration/run-action.test.ts",
  "test/integration/session-views.test.ts",
  "test/update-act.test.ts",
  "test/integration/var-sources.test.ts",
];
// The suite, and what it shares with the tools.
const tests = TEST_ROOTS.map((root) => root + CODE_GLOB);
const SUITE = [...tests, ...LIB_FILES];

export default [
  // Every suite file, including effect adapters, receives a substantive lint.
  {
    files: SUITE,
    languageOptions: { parser: tsparser, ecmaVersion: "latest", sourceType: "module" },
    rules: { "no-unreachable": "error" },
  },
  {
    files: tests.map((pattern) => [pattern, JS_GLOB]),
    languageOptions: { globals: { ...globals.node, ...globals.jest, releaseTestFixture: "readonly", testEnds: "readonly" } },
    rules: { "no-undef": ["error", { typeof: true }] },
  },
  {
    files: SUITE,
    ignores: [
      "test/setup.ts",
      "test/unit-global-setup.ts",
      "test/helpers/in-worker-daemon.ts",
    ],
    languageOptions: { parser: tsparser, ecmaVersion: "latest", sourceType: "module" },
    rules: { "no-restricted-syntax": ["error", ...ENV_WRITES] },
  },
  {
    files: SUITE,
    ignores: [...REAL_LAUNCHER_ADAPTERS, ...REAL_LAUNCHER_EXCEPTIONS],
    languageOptions: { parser: tsparser, ecmaVersion: "latest", sourceType: "module" },
    plugins: { zones: zonesPlugin },
    rules: { "zones/import-direction": ["error", "suite"] },
  },
];
