import { withoutCheckout } from "../helpers/working-directory";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { unscriptedRuns } from "../../scripts/lib/draw-fixtures/fake-launcher";
import { heapUsed } from "../helpers/gc";
import { loadChain } from "../helpers/discovered-load";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { registerDslConfig } from "../../src/dsl/render";
import { SourceRegistry } from "../../src/var-system/sources";
import { VariableStore } from "../../src/var-system/store";
import { SessionState } from "../../src/renderer/session-state";
import { COMPILE_BYTES } from "../../src/renderer/render-cache";
import { heldClock } from "../helpers/held-clock";

// [LAW:verifiable-goals] The 2026-09-03 outage in numbers: the helper preamble
// re-parsed into every template cost ~30 MB per registered config; the daemon
// holds one per (projectDir, cwd) and sat at 600+ MB with twenty. Helpers are
// now one shared Defines (src/dsl/render.ts compileHelpers), which brought a
// stdlib config to ~1.2 MB; the stdlib has grown since (~4.2 MB at
// brandon-settings-coverage-g4p.lx2, whose per-placement threshold controls
// added ~0.2 MB; 8.2 MB by brandon-unfiled-3248.8ro6 step 6, part 1, and
// 8.3 MB once part 2 classified every template's reads of the instant — 8.6 MB
// as CI measured it). The bundled preset with editable placement looks
// registers in about 23 MiB. Hold it to the same allowance the renderer
// charges for a compiled config.

function registerStdlib() {
  const warnings: string[] = [];
  const { config, dropped } = loadChain([], DEFAULT_DSL_CONFIG, {
    warned: (lines) => warnings.push(...lines.map(({ message }) => message)),
  });
  expect({ warnings, dropped }).toEqual({ warnings: [], dropped: [] });
  const store = new VariableStore(heldClock(new Date(0)));
  const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState: new SessionState() });
  return {
    registry,
    compiled: registerDslConfig(config, registry, withoutCheckout("/tmp")),
  };
}

test("a registered stdlib config stays within its measured heap budget, helpers included", () => {
  const keep = [registerStdlib()];
  const before = heapUsed();
  const K = 4;
  for (let i = 0; i < K; i++) keep.push(registerStdlib());
  const perConfig = (heapUsed() - before) / K;
  for (const { registry } of keep) registry.dispose();
  expect(perConfig).toBeLessThan(COMPILE_BYTES);
});
