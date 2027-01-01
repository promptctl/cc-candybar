import { strToU8, zipSync } from "fflate";
import { bodyOf } from "../src/render/part";
import type { PanelRow } from "../src/render/picture";
import { describeLink, linkStretches, effectsOf } from "../src/click/read";
import { VERB_RUN, isBarLink } from "../src/click/wire";
import { revisionOf } from "../src/config/config-snapshot";
import { DEFAULT_DSL_CONFIG } from "../src/config/default-dsl-config";
import { installedRoots, layerOf, sessionPlugins, snapshotOf } from "../src/daemon/config-discovery/discover";
import { diskFiles } from "../src/daemon/config-discovery/discovery-files";
import { locations } from "../src/daemon/paths";
import type { World } from "../src/host";
import type { Frame } from "../src/render/frame";
import { LoadTable, loadOrigin } from "../src/renderer/render-cache";
import { SessionState } from "../src/renderer/session-state";
import { systemRegion } from "../src/utils/region";
import { JSON5_DIALECT, insertSegmentRef, removeSegmentRef, setValue } from "../src/config/json5-edit";
import { parseJson5Syntax } from "../src/config/loader/diagnostics";
import { droppedPluginNotice, listedPath, pluginList } from "../src/config/loader/plugins";
import { isPlainObject } from "../src/config/loader/validate-core";
import { listResolvablePaletteNames } from "../src/themes/policy";
import type { Cell, Download, Plugin, Row, RowChange } from "./guide-api";
import offlineService from "../examples/plugins/service/service.json";
import catalog from "./catalog.json";
import { CONFIG_FILE, HOME, REPO, currentConfig, pluginFiles, pluginPath } from "./world";

export const segments = Object.entries(DEFAULT_DSL_CONFIG.segments).flatMap(([name, segment]) =>
  segment.description ? [{ name, description: segment.description }] : [],
);

export const themes = listResolvablePaletteNames();

// [LAW:one-source-of-truth] Re-read the applied file, including menu saves.
// Only offer the single-row controls for a layout they can represent.
export function describe(source: string) {
  const parsed = parseJson5Syntax(source);
  if (parsed.kind === "invalid") throw new Error(parsed.issue.message);
  if (!isPlainObject(parsed.value)) throw new Error("Expected a config object.");
  const paths = (pluginList(parsed.value.plugins) ?? []).map((ref) => listedPath(ref, CONFIG_FILE, HOME));
  const plugins = (Object.keys(catalog.plugins) as Plugin[]).filter((name) =>
    paths.includes(`${pluginPath(name)}/plugin.json5`),
  );
  return { row: editableRow(parsed.value), plugins };
}

// [LAW:one-source-of-truth] The applied file decides what travels with it.
// Pasting a plugin recipe into any editor must yield the same working kit.
export function download(support: readonly Plugin[] = []): Download {
  const source = currentConfig();
  const plugins = [...new Set([...describe(source).plugins, ...support])];
  if (!plugins.length)
    return {
      filename: "config.json5",
      bytes: strToU8(source).slice().buffer,
      type: "text/plain;charset=utf-8",
    };
  // [LAW:no-ambient-temporal-coupling] The saved project travels, the
  // browser's running process and its model controls end at this tab.
  const files: Record<string,string> = { "config.json5": source, ...pluginFiles(plugins) };
  if(plugins.includes("service")) files["plugins/service/"+catalog.plugins.service.data] = JSON.stringify(offlineService);
  const contents = Object.fromEntries(Object.entries(files).map(([name, text]) => [name, strToU8(text)]));
  return {
    filename: `cc-candybar-${plugins.join("-")}.zip`,
    bytes: zipSync(contents, { level: 0 }).slice().buffer,
    type: "application/zip",
  };
}

function editableRow({ globals, root, presets, insert }: Record<string, unknown>): Row | null {
  if (!isPlainObject(globals) || !isPlainObject(root)) return null;
  // A preset can restage the visible root or override its palette.
  if (globals.preset !== undefined || presets !== undefined || insert !== undefined) return null;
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
  if ("palette" in change)
    return setValue(source, ["globals", "palette"], JSON.stringify(change.palette), JSON5_DIALECT);
  // Reuse the same splices as menu edits. Reprinting an array would drop
  // hand-written comments, including comments on unrelated segments.
  const root = ["root"] as const;
  const removed = (name: string) => {
    const rest = removeSegmentRef(source, root, name);
    if (rest === null) throw new Error(`The row no longer contains ${name}.`);
    return rest;
  };
  if ("remove" in change) return removed(change.remove);
  const edited =
    "move" in change
      ? insertSegmentRef(removed(change.move), root, change.move, change.anchor, change.relation)
      : insertSegmentRef(source, root, change.add, change.after, "after");
  if (edited === null) throw new Error("The row changed. Check the updated config before editing.");
  return edited;
}

// [LAW:single-enforcer] A normal reload keeps drawing the last working bar on
// error. Ask the renderer about the candidate *before* publishing it for export.
export function guideSnapshot(text: string, dirs: ReturnType<typeof locations>) {
  return snapshotOf(sessionPlugins(installedRoots(dirs), diskFiles.checkout(REPO)), [
    layerOf("user", CONFIG_FILE, { kind: "text", text }, HOME),
  ]);
}

export function inspectConfig(text: string, world: World): readonly string[] {
  const dirs = locations(world.host);
  const snapshot = guideSnapshot(text, dirs);
  const deps = {
    locations: dirs,
    clock: world.clock,
    region: systemRegion(),
    sessionState: new SessionState(),
  };
  const loaded = loadOrigin(REPO, revisionOf(snapshot), deps, null, new LoadTable(deps));
  if (loaded.kind === "failed") throw new Error(loaded.error);
  try {
    // A typo in a placement is recoverable on a running bar. A recipe silently
    // missing the very cell just added isn't ready to take home.
    const errors = [
      ...loaded.state.broken.map((e) => e.message),
      ...loaded.state.dropped.map((e) => e.message),
      ...loaded.state.plugins.dropped.map(droppedPluginNotice),
    ];
    if (errors.length) throw new Error(errors.join("\n"));
    return loaded.warnings.map((w) => w.message);
  } finally {
    loaded.state.registry.dispose();
  }
}

// A multi-colour action (e.g. a palette swatch) gets one keyboard stop.
// [LAW:one-source-of-truth] Use the window's own resolved colours and the
// matching frame's published destinations. An action name alone is not a URL.
function describeAction(url:string,text:string,session:string) {
  // The signed argument payload is for the local program, not its tooltip.
  if(isBarLink(url)){
    const effects=effectsOf(url);
    if(effects.length===1 && effects[0]!.verb===VERB_RUN) return "Run "+effects[0]!.args[1];
    if(effects.some((e)=>e.verb===VERB_RUN))
      return effects
        .map(({verb,args})=>
          verb===VERB_RUN
            ? `Run ${args[1] ?? ""}`.trim()
            : [verb,...args.map((a)=>a===session?"<session>":a)].join(" "))
        .join(" ; ");
  }
  return describeLink({url,text},session);
}

// [LAW:one-source-of-truth] A panel press and a terminal cell describe
// a published address the same way, including local program actions.
export function cellLink(url: string, session: string, text?: string): NonNullable<Cell["link"]> {
  const description = describeAction(url, text ?? "", session);
  return { url, label: text ?? description, internal: isBarLink(url), description };
}

export function cells(frame: Frame, rows: readonly PanelRow[], session: string): Cell[][] {
  return rows.map((row, y) =>
    linkStretches(frame.rows[y]!).flatMap(({ start, end, url, text }) => {
      const runs = row.runs.slice(start, end);
      if (url === undefined) return [{ runs }];
      // A single signed link can span independently arriving placements.
      // Preserve its binding on each actual body, with all its styled runs.
      const parts: Cell[] = [];
      for (let first = 0; first < runs.length; ) {
        const key = bodyOf(runs[first]!);
        let next = first + 1;
        while (next < runs.length && bodyOf(runs[next]!) === key) next++;
        const part = runs.slice(first, next);
        const label = first === 0 && next === runs.length ? text.trim() : part.map(r => r.text).join("").trim();
        parts.push({ runs: part, link: {
          ...cellLink(url, session, label),
          gestures: frame.rows[y]!.runs[start + first]!.region?.gestures,
        } });
        first = next;
      }
      return parts;
    }),
  );
}
