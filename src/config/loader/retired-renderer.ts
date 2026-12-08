// [LAW:one-source-of-truth] The settings the one renderer setting replaced, and
// what each meant: the three switches that each turned a display on, and the
// `claude` spelling of the renderer. A config that still carries one loads,
// and each is a ⚠ naming the renderer value to write instead; the load never
// rewrites the file. The schema, the loader and the notice all read this table.

import {
  RENDERERS,
  RENDERER_NAMES,
  RENDERER_SETTING,
  type Renderer,
} from "../lanes.js";
import { speedSettingOf } from "../globals-fields.js";
import { noteRetired, type FieldSpec } from "./validate-core.js";

// Each retired switch, by the renderer that draws what it turned on.
export const RETIRED_SWITCHES = {
  experimentalStatusline: "juiced",
  experimentalPane: "tmux",
  experimentalWindow: "web",
} as const satisfies Readonly<Record<string, Renderer>>;
type RetiredSwitch = keyof typeof RETIRED_SWITCHES;
export const RETIRED_SWITCH_NAMES = Object.keys(
  RETIRED_SWITCHES,
) as readonly RetiredSwitch[];
export const isRetiredSwitch = (key: string): key is RetiredSwitch =>
  Object.hasOwn(RETIRED_SWITCHES, key);

// [LAW:one-source-of-truth] The one session-wide animation speed, replaced by
// each renderer's own: it has no renderer to belong to. A config that still
// writes it loads with a ⚠ naming the settings to write instead, and a
// session's stored pick of it is dropped by name.
export const RETIRED_SPEED = "animationSpeed";
export const RETIRED_SPEED_DESCRIPTION =
  "Replaced by each renderer's own speed.";
export const retiredSpeedFix = (): string =>
  `set the speed of each renderer it should apply to instead: ${RENDERER_NAMES.map(speedSettingOf).join(", ")}`;

// The renderer spellings that name a renderer under another name now.
const RETIRED_RENDERERS = {
  claude: "native",
} as const satisfies Readonly<Record<string, Renderer>>;
const isRetiredRenderer = (
  value: unknown,
): value is keyof typeof RETIRED_RENDERERS =>
  typeof value === "string" && Object.hasOwn(RETIRED_RENDERERS, value);

const spell = (renderer: Renderer): string =>
  `${JSON.stringify(renderer)} (${RENDERERS[renderer].label})`;

// [LAW:parse-dont-validate] A retired spelling of the renderer reads as the
// renderer it names, with a ⚠ to write that name; every other value is the
// live spec's to judge.
// [LAW:one-source-of-truth] The schema admits what the loader loads: the live
// values, or a retired one marked deprecated with its replacement.
export function acceptingRetiredRenderers(
  live: FieldSpec<Renderer>,
): FieldSpec<Renderer> {
  return {
    ...live,
    json: {
      anyOf: [
        live.json,
        ...Object.entries(RETIRED_RENDERERS).map(([name, now]) => ({
          const: name,
          deprecated: true,
          description: `Replaced by ${RENDERER_SETTING}: ${JSON.stringify(now)}.`,
        })),
      ],
    },
    parse: (ctx, path, field, raw) => {
      const value = raw[field];
      if (!isRetiredRenderer(value)) return live.parse(ctx, path, field, raw);
      const now = RETIRED_RENDERERS[value];
      noteRetired(
        ctx,
        path,
        field,
        `${JSON.stringify(value)} was renamed — write ${path}.${RENDERER_SETTING}: ${spell(now)}`,
      );
      return now;
    },
  };
}

// The renderer a globals block chooses, in either spelling; null for none.
function chosenIn(block: Record<string, unknown>): Renderer | null {
  const value = block[RENDERER_SETTING];
  if (isRetiredRenderer(value)) return RETIRED_RENDERERS[value];
  return RENDERER_NAMES.find((name) => name === value) ?? null;
}

// What a block that still writes `name` should write instead, judged against
// what it says beside it: a renderer beside a switch decides, and the switch
// is only stale; switches alone that turn on more than one display name each
// choice without picking one, since a session has exactly one renderer.
export function retiredSwitchFix(
  name: RetiredSwitch,
  block: Record<string, unknown>,
  path: string,
): string {
  const chosen = chosenIn(block);
  if (chosen !== null)
    return `${path}.${RENDERER_SETTING}: ${spell(chosen)} chooses how the bar is drawn: delete it`;
  if (block[name] !== true) return "delete it";
  const on = RETIRED_SWITCH_NAMES.filter((n) => block[n] === true).map(
    (n) => RETIRED_SWITCHES[n],
  );
  return on.length === 1
    ? `set ${path}.${RENDERER_SETTING}: ${spell(on[0]!)} instead`
    : `a session has one renderer, so set ${path}.${RENDERER_SETTING} to one of ${on.map(spell).join(", ")} instead`;
}

// The schema's word on a retired switch: still a flag, read by nothing.
export const RETIRED_SWITCH_DESCRIPTION = (name: RetiredSwitch): string =>
  `Replaced by globals.${RENDERER_SETTING}: ${JSON.stringify(RETIRED_SWITCHES[name])}.`;
