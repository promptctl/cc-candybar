import { panelRows } from "../src/bar-window/panel-rows";
import { describeLink } from "../src/click/read";
import { revisionOf } from "../src/config/config-snapshot";
import { DEFAULT_DSL_CONFIG } from "../src/config/default-dsl-config";
import { installedRoots, layerOf, sessionPlugins, snapshotOf } from "../src/daemon/config-discovery/discover";
import { diskFiles } from "../src/daemon/config-discovery/discovery-files";
import { createGates } from "../src/daemon/foundations/gates";
import { locations } from "../src/daemon/paths";
import type { World } from "../src/host";
import { hrefOfDrawnLink } from "../src/render/drawn-link";
import type { Frame } from "../src/render/frame";
import { LoadTable, loadOrigin } from "../src/renderer/render-cache";
import { SessionState } from "../src/renderer/session-state";
import { systemRegion } from "../src/utils/region";
import { JSON5_DIALECT, setValue } from "../src/config/json5-edit";
import { parseJson5Syntax } from "../src/config/loader/diagnostics";
import { isPlainObject } from "../src/config/loader/validate-core";
import { listResolvablePaletteNames } from "../src/themes/policy";
import type { Cell, Row, RowChange } from "./guide-api";
import { CONFIG_FILE, HOME, REPO } from "./world";

export const segments = Object.entries(DEFAULT_DSL_CONFIG.segments).flatMap(([name, segment]) =>
  segment.description ? [{ name, description: segment.description }] : [],
);

export const themes = listResolvablePaletteNames();

// [LAW:one-source-of-truth] Re-read the applied file, including menu saves.
// Only offer the single-row controls for a layout they can represent.
export function row(source: string): Row | null {
  const result = parseJson5Syntax(source);
  if (result.kind !== "parsed" || !isPlainObject(result.value)) return null;
  const { globals, root } = result.value;
  if (!isPlainObject(globals) || !isPlainObject(root)) return null;
  const { palette } = globals;
  const names = root.h;
  if (typeof palette !== "string" || !themes.includes(palette)) return null;
  if (
    !Array.isArray(names) ||
    !names.length ||
    new Set(names).size !== names.length ||
    !names.every((name) => segments.some((s) => s.name === name))
  )
    return null;
  return { palette, names };
}

export function changeRow(source: string, change: RowChange): string {
  return "palette" in change
    ? setValue(source, ["globals", "palette"], JSON.stringify(change.palette), JSON5_DIALECT)
    : setValue(source, ["root", "h"], JSON.stringify(change.names), JSON5_DIALECT);
}

// [LAW:single-enforcer] A normal reload keeps drawing the last working bar on
// error. Ask the renderer about the candidate *before* publishing it for export.
export function inspectConfig(text: string, world: World): readonly string[] {
  const dirs = locations(world.host);
  const snapshot = snapshotOf(sessionPlugins(installedRoots(dirs), diskFiles.checkout(REPO)), [
    layerOf("user", CONFIG_FILE, { kind: "text", text }, HOME),
  ]);
  const deps = {
    locations: dirs,
    clock: world.clock,
    region: systemRegion(),
    gates: createGates(),
    sessionState: new SessionState(),
  };
  const loaded = loadOrigin(REPO, revisionOf(snapshot), deps, null, new LoadTable(deps));
  if (loaded.kind === "failed") throw new Error(loaded.error);
  try {
    // A typo in a placement is recoverable on a running bar. A recipe silently
    // missing the very cell just added isn't ready to take home.
    if (loaded.state.dropped.length) throw new Error(loaded.state.dropped.map((e) => e.message).join("\n"));
    return loaded.warnings.map((w) => w.message);
  } finally {
    loaded.state.registry.dispose();
  }
}

// A multi-colour action (e.g. a palette swatch) gets one keyboard stop.
// [LAW:one-source-of-truth] Use the window's own resolved colours and the
// matching frame's published destinations. An action name alone is not a URL.
export function cells(frame: Frame, session: string): Cell[][] {
  return panelRows(frame).map((row, y) => {
    const cells: { link: Cell["link"]; runs: (typeof row.runs)[number][] }[] = [];
    for (const [x, run] of row.runs.entries()) {
      const link = frame.rows[y]!.runs[x]!.link;
      const url = link === undefined ? undefined : hrefOfDrawnLink(link);
      const last = cells.at(-1);
      if (last && last.link?.url === url) {
        last.runs.push(run);
      } else {
        cells.push({
          link:
            url === undefined
              ? undefined
              : { url, description: describeLink({ url, text: run.text }, session) },
          runs: [run],
        });
      }
    }
    return cells;
  });
}
