import { actionMembers } from "../src/config/action";
import { DEFAULT_DSL_CONFIG } from "../src/config/default-dsl-config";
import { childrenOf, placementId, type LayoutNode, type ValidatedConfig } from "../src/config/dsl-types";
import { placementKeyScope, type PlacementIdentity } from "../src/config/placement-identity";
import { presetRoot } from "../src/config/presets";
import { parseJson5Syntax } from "../src/config/loader/diagnostics";
import { ownedBy, pluginNs } from "../src/config/loader/plugin-scope";
import { SEGMENT_TEMPLATE_FIELDS } from "../src/config/loader/plugins";
import { declaredVariables, templateActionRefs, templateHelperCalls } from "../src/config/loader/refs";
import { isPlainObject } from "../src/config/loader/validate-core";
import { valueReads } from "../src/config/loader/value-reads";
import type { DrawSelection } from "../src/dsl/render";
import { motionOf } from "../src/bar-window/motion";
import { runOf, type Frame, type Run } from "../src/render/frame";
import type { Cell, Fragment, Plugin, Reading } from "./guide-api";
import { loadSnapshot } from "../src/config/dsl-loader";
import { describe, guideSnapshot } from "./preview";
import { HOME, pluginFiles } from "./world";
import catalog from "./catalog.json";
import { compareStructural } from "mobx";

interface Trace {
  config: ValidatedConfig;
  placement: PlacementIdentity;
  settings: object;
}

// [LAW:locality-or-seam] An enumerable symbol follows the daemon's copies of
// a run without becoming part of the wire format or the installed renderer.
const origin = Symbol("placement");
type Traced = Run & { [origin]?: Trace };

// A sampling clock moves without changing the plugin reading.
function observation(run: object) {
  const motion = motionOf(run);
  if (!motion) return;
  const { clock: _clock, ...reading } = motion;
  return reading;
}

// [LAW:one-source-of-truth] Equal printed bytes may belong to different
// placements. A change to an inspected setting also merits a new picture.
export function sameOrigins(before: Frame<string>, after: Frame<string>) {
  return (
    before.rows.length === after.rows.length &&
    before.rows.every(({ runs }, y) => {
      const next = after.rows[y]!.runs;
      return (
        runs.length === next.length &&
        runs.every((run, x) => {
          const a = (run as Traced)[origin];
          const b = (next[x] as Traced)[origin];
          return (
            compareStructural(run.region, next[x]!.region) &&
            a?.config === b?.config &&
            compareStructural(a?.placement, b?.placement) &&
            compareStructural(a?.settings, b?.settings) &&
            compareStructural(observation(run), observation(next[x]!))
          );
        })
      );
    })
  );
}

export const traceRuns: NonNullable<DrawSelection["traceRuns"]> = (config, nodes) => {
  const byId = new Map(nodes.map((node) => [node.placement.id, node]));
  return (items) => {
    const owners = new Map<object, Trace>();
    for (const { owner, placement } of items) {
      const node = byId.get(placement.id);
      if (node)
        owners.set(owner, {
          config,
          placement: node.placement,
          settings: { ...node.shownSettings },
        });
    }
    return (segment, depth) => {
      const run: Traced = runOf(segment, depth);
      for (let a = segment.style?.anchor; a; a = a.inner) {
        const trace = owners.get(a.owner);
        if (trace) {
          run[origin] = trace;
          break;
        }
      }
      return run;
    };
  };
};

// [LAW:locality-or-seam] The authoring tree belongs to a preview and
// changes with the saved config. Probes update live data independently.
export function authoringTree(dirs: Parameters<typeof guideSnapshot>[1]) {
  let last: { source: string; placed: ReturnType<typeof loadSnapshot>["placed"] } | undefined;
  return (source: string) => {
    if (last?.source === source) return last.placed;
    const { placed } = loadSnapshot(guideSnapshot(source, dirs), HOME, DEFAULT_DSL_CONFIG, {
      warned: () => {},
    });
    last = { source, placed };
    return placed;
  };
}

// [LAW:one-source-of-truth] A link can span styles and a placement can span
// links and lines. Keep the two partitions independent over the same runs.
export function fragments(
  frame: Frame,
  lines: Cell[][],
  source: string,
  tree: ReturnType<typeof authoringTree>,
): Fragment[][] {
  const seen = new Map<string, Reading>();
  return lines.map((line, y) => {
    const result: Fragment[] = [];
    const runs = frame.rows[y]!.runs as readonly Traced[];
    let x = 0;
    for (const cell of line) {
      for (const run of cell.runs) {
        const trace = runs[x++]![origin];
        let reading: Reading | undefined;
        if (trace) {
          const key = placementKeyScope(trace.placement);
          reading = seen.get(key);
          if (!reading) {
            const { id, preset, segment: name } = trace.placement;
            reading = {
              key,
              name,
              id,
              preset,
              motion: observation(run),
              value: "",
              links: [],
              explain: () => explain(trace, source, tree),
            };
            seen.set(key, reading);
          }
          reading.value += run.text;
          if (cell.link && !reading.links.includes(cell.link.description))
            reading.links.push(cell.link.description);
        }
        const last = result.at(-1);
        if (last && last.reading === reading) last.runs = [...last.runs, run];
        else result.push({ reading, runs: [run] });
      }
    }
    return result;
  });
}

function find(
  node: LayoutNode,
  id: string,
  gates: string[] = [],
): { node: Extract<LayoutNode, { kind: "segment" }>; gates: string[] } | undefined {
  if (node.kind === "segment" && placementId(node) === id) return { node, gates };
  for (const child of childrenOf(node)) {
    const found = find(child, id, node.when ? [...gates, node.when] : gates);
    if (found) return found;
  }
  return undefined;
}

const pretty = (value: unknown) => JSON.stringify(value, null, 2);
function explain(
  { config, placement, settings }: Trace,
  source: string,
  tree: ReturnType<typeof authoringTree>,
): ReturnType<Reading["explain"]> {
  const { segment: name, preset, id } = placement;
  const decl = config.segments[name]!;
  const parsed = parseJson5Syntax(source);
  if (parsed.kind === "invalid" || !isPlainObject(parsed.value))
    throw new Error("Cannot read the applied config.");
  const raw = parsed.value;
  const authored = isPlainObject(raw.segments) && Object.hasOwn(raw.segments, name);
  const builtin = Object.hasOwn(DEFAULT_DSL_CONFIG.segments, name);
  // [LAW:one-source-of-truth] Copy the placement before the loader adds
  // edit-mode gates and removal actions. Those belong to Candybar itself.
  const located = find(presetRoot(tree(source), preset).node, id);
  const node = located?.node;
  const ref = {
    seg: name,
    id,
    settings: node?.settings,
    when: node?.when,
    lead: node?.lead,
    trail: node?.trail,
  };
  const gates = located?.gates ?? [];
  const templates = [
    ...SEGMENT_TEMPLATE_FIELDS.map((field) => decl[field]),
    ref.when,
    ref.lead,
    ref.trail,
    ...gates,
  ].filter((text): text is string => typeof text === "string");
  const helpers = { ...config.helpers, ...decl.partials };
  const variables = new Map(declaredVariables(config));
  const fold = valueReads({
    names: new Set(variables.keys()),
    helpers,
    actions: config.actions,
  });
  const actions = new Set(templates.flatMap((t) => templateActionRefs(t, helpers).map((a) => a.name)));
  for (const key of actions) {
    const a = config.actions[key];
    if (a) for (const member of actionMembers(a)) actions.add(member);
  }
  const calls = new Set(templates.flatMap((t) => [...templateHelperCalls(t, helpers)]));
  const reads = templates.flatMap((t) => fold.ofTemplate(t));
  const reached = new Set(reads.flatMap((r) => r.reaches));
  for (const key of reached) {
    const v = variables.get(key);
    if (v)
      for (const read of fold.ofVariable(v)) {
        reads.push(read);
        for (const next of read.reaches) reached.add(next);
      }
  }
  const inputs = [...new Set(reads.map((r) => r.path))];
  const files: ReturnType<Reading["explain"]>["files"] = {};
  // A copied row retains the config's declarations. Include their kits
  // even if the selected reading itself uses no external data.
  const installed = describe(source).plugins;
  let plugin: Plugin | undefined;
  for (const p of Object.keys(catalog.plugins) as Plugin[]) {
    const owns = ownedBy(pluginNs({ scope: "plugins", name: p }));
    if (owns(name)) plugin = p;
    if (!installed.includes(p) && ![name, ...inputs, ...reached, ...actions, ...calls].some(owns)) continue;
    const filesFor = pluginFiles([p]);
    const read = (file: string) => filesFor["plugins/" + p + "/" + file]!;
    files[p] = {
      data: read(catalog.plugins[p].data),
      source: read(catalog.plugins[p].definition),
    };
  }
  const generated = !plugin && !authored && !builtin;
  const origin = plugin
    ? "plugins/" + plugin + "/plugin.json5"
    : authored
      ? builtin
        ? "config.json5 · built-in override"
        : "config.json5"
      : builtin
        ? "Built into Candybar"
        : "Candybar menu";
  // Preserve enclosing layout and synthesized controls when a single
  // reference cannot carry their meaning.
  const isolated =
    !!node &&
    !generated &&
    !node.when &&
    !node.opens &&
    !node.insertedBy &&
    !node.drafts &&
    !gates.length &&
    !raw.presets &&
    !raw.insert;
  const configText = isolated ? pretty({ ...raw, root: { h: [ref] } }) : source;
  return {
    origin,
    purpose: decl.description ?? "This placement renders the template below each time its inputs change.",
    inputs,
    code: [
      decl.when && "when  " + decl.when,
      ...gates.map((g) => "parent  " + g),
      ref.when && "placement  " + ref.when,
      decl.template,
      decl.fg && "fg  " + decl.fg,
      decl.bg && "bg  " + decl.bg,
    ]
      .filter(Boolean)
      .join("\n"),
    details: pretty({
      placement: ref,
      settings,
      segment: decl,
      helpers: Object.fromEntries([...calls].map((k) => [k, helpers[k]])),
      actions: Object.fromEntries([...actions].map((k) => [k, config.actions[k]])),
      variables: Object.fromEntries([...reached].map((k) => [k, variables.get(k)])),
    }),
    config: configText,
    isolated,
    files,
  };
}
