// [LAW:one-source-of-truth] The settings the one renderer setting replaced, and
// what each meant: the three switches that each turned a display on, and the
// `claude` spelling of the renderer. A config that still carries one loads, the
// value is read by nothing, and its ⚠ names the renderer value that draws the
// bar as the file meant — the load never rewrites the file. The schema, the
// loader and the notice all read this table.

import { RENDERERS, RENDERER_SETTING, type Renderer } from "../lanes.js";
import { advisory, keyLocator, type Advisory } from "./diagnostics.js";
import { isPlainObject, type FieldSpec } from "./validate-core.js";

// Each retired switch, by the renderer that draws what it turned on.
export const RETIRED_SWITCHES = {
  experimentalStatusline: "juiced",
  experimentalPane: "tmux",
  experimentalWindow: "web",
} as const satisfies Readonly<Record<string, Renderer>>;
type RetiredSwitch = keyof typeof RETIRED_SWITCHES;
const SWITCH_NAMES = Object.keys(RETIRED_SWITCHES) as readonly RetiredSwitch[];

// The renderer spellings that name a renderer under another name now.
export const RETIRED_RENDERERS = {
  claude: "native",
} as const satisfies Readonly<Record<string, Renderer>>;

// [LAW:parse-dont-validate] A retired spelling of the renderer reads as no
// value at all, so the layers beneath decide, and every other value is the
// live spec's to judge. The notice below says what to write instead.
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
    parse: (ctx, path, field, raw) =>
      typeof raw[field] === "string" &&
      Object.hasOwn(RETIRED_RENDERERS, raw[field])
        ? undefined
        : live.parse(ctx, path, field, raw),
  };
}

const spell = (renderer: Renderer): string =>
  `${RENDERER_SETTING}: ${JSON.stringify(renderer)} (${RENDERERS[renderer].label})`;

// What one `globals` block says that the renderer setting replaced: each
// retired key's advisory, judged against what the block says beside it. A
// valid renderer beside a switch wins, and the switch is only stale; switches
// alone that turn on more than one display name each choice without picking
// one, since a session has exactly one renderer.
function blockNotices(
  file: string,
  at: (path: readonly string[]) => string,
  path: readonly string[],
  block: Record<string, unknown>,
): Advisory[] {
  const where = path.join(".");
  const renderer = block[RENDERER_SETTING];
  const chosen =
    typeof renderer === "string" && Object.hasOwn(RENDERERS, renderer)
      ? (renderer as Renderer)
      : null;
  const on = SWITCH_NAMES.filter((name) => block[name] === true);
  const notices = SWITCH_NAMES.filter((name) => name in block).map((name) => {
    const intended = RETIRED_SWITCHES[name];
    const fix =
      chosen !== null
        ? `${where}.${spell(chosen)} chooses how the bar is drawn: delete it`
        : block[name] !== true
          ? "delete it"
          : on.length === 1
            ? `set ${where}.${spell(intended)} instead`
            : `a session has one renderer, so set ${where}.${RENDERER_SETTING} to one of ${on.map((n) => spell(RETIRED_SWITCHES[n])).join(", ")} instead`;
    return advisory(
      ["retired-setting", file, `${where}.${name}`],
      `${at([...path, name])}: ${where}.${name} is no longer read — ${fix}`,
    );
  });
  if (
    typeof renderer === "string" &&
    Object.hasOwn(RETIRED_RENDERERS, renderer)
  )
    notices.push(
      advisory(
        ["retired-setting", file, `${where}.${RENDERER_SETTING}`],
        `${at([...path, RENDERER_SETTING])}: ${where}.${RENDERER_SETTING} ${JSON.stringify(renderer)} is no longer a renderer — set ${where}.${spell(RETIRED_RENDERERS[renderer as keyof typeof RETIRED_RENDERERS])}`,
      ),
    );
  return notices;
}

// [LAW:no-silent-failure] Every retired renderer setting a file still writes,
// in its top-level globals and in each preset's, as a ⚠ that names the value
// to write instead.
export function retiredRendererNotices(
  file: string,
  source: string,
  json: unknown,
): readonly Advisory[] {
  if (!isPlainObject(json)) return [];
  const lineOf = keyLocator(source);
  const at = (path: readonly string[]): string => {
    const line = lineOf([...path]);
    return line === undefined ? file : `${file}:${line}`;
  };
  const blocks: Array<readonly [readonly string[], unknown]> = [
    [["globals"], json.globals],
    ...(isPlainObject(json.presets)
      ? Object.entries(json.presets).map(
          ([name, preset]) =>
            [
              ["presets", name, "globals"],
              isPlainObject(preset) ? preset.globals : undefined,
            ] as const,
        )
      : []),
  ];
  return blocks.flatMap(([path, block]) =>
    isPlainObject(block) ? blockNotices(file, at, path, block) : [],
  );
}

// The schema's word on a retired switch: still a flag, read by nothing.
export const RETIRED_SWITCH_DESCRIPTION = (name: RetiredSwitch): string =>
  `Replaced by globals.${RENDERER_SETTING}: ${JSON.stringify(RETIRED_SWITCHES[name])}.`;
export const RETIRED_SWITCH_NAMES = SWITCH_NAMES;
