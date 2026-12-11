// Per-placement settings (brandon-segment-settings-i4n.qzi): a segment
// DECLARES its settings, each PLACEMENT in `root` is an instance with its own
// id and values, and the segment's templates read `.settings.<name>` scoped to
// the placement being rendered.
import { textOf } from "../../src/render/frame";
import type { Frame } from "../../src/render/frame";
import { linkUrls } from "../helpers/frame";
import type { RichText } from "@promptctl/rich-js";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { listResolvablePaletteNames } from "../../src/themes/policy";
import { ConfigError } from "../../src/config/dsl-loader";
import { effectsOf, landsAt } from "../helpers/click";
import { buildRig } from "../helpers/rig";
import { menuKeyOf } from "../helpers/menu-key";
import { mintPlacement } from "../../src/config/layout-ops";
import { arrangedSegment } from "../../src/config/edit-chrome";
import { insertSegmentRef, removeSegmentRef } from "../../src/config/json5-edit";
import type { LayoutNode } from "../../src/config/dsl-types";
import { resolvedStyle } from "../../src/render/rich-theme.js";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
const S1 = sessionIdOf("s1");

const ALLOWED = new Set(listResolvablePaletteNames());

function placementBar(src: string) {
  const rig = buildRig({ source: src, sessionId: S1 });
  // The cells of the latest draw, read through `segments` after a render.
  let latest: ReadonlyMap<string, readonly RichText[]> = new Map();
  const render = (): Frame => {
    const drawn = rig.draw();
    latest = drawn.segments;
    return drawn.frame;
  };
  // The text one placement drew in the latest draw, by its id.
  const textOf = (id: string): string =>
    (latest.get(id) ?? [])
      .map((t) => t.plain)
      .join("")
      .trim();
  return { ...rig, segments: () => latest, render, textOf };
}

// One definition, three placements: the bare one reads every default, the
// other two set their own values.
const CLOCK_SRC = `{
  segments: {
    clock: {
      template: '{{ if .settings.seconds }}hh:mm:ss{{ else }}hh:mm{{ end }} {{ .settings.zone }} x{{ .settings.width }}',
      settings: {
        seconds: { label: 'Seconds', domain: 'bool', default: false },
        zone: { label: 'Zone', domain: ['local', 'utc'], default: 'local' },
        width: { label: 'Width', domain: { min: 1, max: 9 }, default: 3 },
      },
    },
  },
  root: { h: [
    'clock',
    { seg: 'clock', id: 'utcClock', settings: { zone: 'utc', seconds: true } },
    { seg: 'clock', id: 'wide', settings: { width: 9 } },
  ] },
}`;

describe("a placement renders with its own settings", () => {
  test("each placement of one segment reads its own values, the rest defaults", () => {
    const rt = placementBar(CLOCK_SRC);
    rt.render();
    expect(rt.textOf("clock")).toBe("hh:mm local x3");
    expect(rt.textOf("utcClock")).toBe("hh:mm:ss utc x3");
    expect(rt.textOf("wide")).toBe("hh:mm local x9");
  });

  test("a setting reaches the segment's `when`, `bg:` and `fg:` too", () => {
    const rt = placementBar(`{
      segments: {
        tag: {
          template: 'tag',
          when: '{{ .settings.shown }}',
          bg: '{{ if .settings.alarm }}#ff0000{{ else }}#000000{{ end }}',
          settings: {
            shown: { label: 'Shown', domain: 'bool', default: true },
            alarm: { label: 'Alarm', domain: 'bool', default: false },
          },
        },
      },
      root: { h: [
        { seg: 'tag', id: 'quiet' },
        { seg: 'tag', id: 'loud', settings: { alarm: true } },
        { seg: 'tag', id: 'gone', settings: { shown: false } },
      ] },
    }`);
    rt.render();
    const bgOf = (id: string) =>
      resolvedStyle(rt.segments().get(id)![0]!.style).bgcolor?.value?.hex;
    expect(bgOf("quiet")).toBe("#000000");
    expect(bgOf("loud")).toBe("#ff0000");
    expect(rt.segments().has("gone")).toBe(false);
  });
});

describe("a setting named like an Object member", () => {
  test("an unset one reads its declared default, never the inherited member", () => {
    const rt = placementBar(`{
      segments: {
        tag: {
          template: '{{ if .settings.toString }}yes{{ else }}no{{ end }}',
          settings: {
            toString: { label: 'T', domain: 'bool', default: false },
            compact: { label: 'C', domain: 'bool', default: false },
          },
        },
      },
      root: { h: [{ seg: 'tag', settings: { compact: true } }] },
    }`);
    rt.render();
    expect(rt.textOf("tag")).toBe("no");
  });
});

describe("two placements of a menu-hosting segment open independently", () => {
  const SRC = `{
    actions: { applyTheme: { set: 'theme', from: 'themes' } },
    segments: { picker: { template: 'T {{ menu "applyTheme" "▸" "▾" }}' } },
    root: { h: ['picker', { seg: 'picker', id: 'second' }] },
  }`;

  test("each placement's menu is keyed by its id, and opening one leaves the other closed", async () => {
    const rt = placementBar(SRC);
    expect(rt.config.variables[menuKeyOf("picker", "applyTheme")]).toBeDefined();
    expect(rt.config.variables[menuKeyOf("picker", "applyTheme", "second")]).toBeDefined();
    const open = async (key: string): Promise<void> => {
      const url = linkUrls(rt.render()).find((u) =>
        effectsOf(u).some(
          (e) => landsAt(rt.config, e, key, "applyTheme"),
        ),
      );
      if (url === undefined) throw new Error(`no toggle for ${key}`);
      await rt.click(url);
    };
    await open(menuKeyOf("picker", "applyTheme", "second"));
    expect(rt.sessionState.get(S1, menuKeyOf("picker", "applyTheme", "second"))).toBe(
      "applyTheme",
    );
    rt.render();
    // The open copy drops its picker body; the other still draws its glyph only.
    expect(rt.segments().get("second")!.length).toBeGreaterThan(
      rt.segments().get("picker")!.length,
    );
    await open(menuKeyOf("picker", "applyTheme"));
    expect(rt.sessionState.get(S1, menuKeyOf("picker", "applyTheme"))).toBe(
      "applyTheme",
    );
    expect(rt.sessionState.get(S1, menuKeyOf("picker", "applyTheme", "second"))).toBe(
      "applyTheme",
    );
  });
});

describe("a placement is named by its id", () => {
  test("a placement whose settings break its template is the one the error names", () => {
    const rt = placementBar(`{
      segments: {
        tag: {
          template: '{{ if .settings.boom }}{{ ramp 1 "step" 5 "#ff0000" 1 "#0000ff" }}{{ end }}ok',
          settings: { boom: { label: 'Boom', domain: 'bool', default: false } },
        },
      },
      root: { h: ['tag', { seg: 'tag', id: 'broken', settings: { boom: true } }] },
    }`);
    const text = textOf(rt.render());
    expect(rt.textOf("tag")).toBe("ok");
    expect(text).toContain("⚠ broken: ");
  });

  test("two presets may give one id to two different menu-hosting segments", () => {
    const config = parseAndValidate(
      "<test>",
      `{
        actions: { applyTheme: { set: 'theme', from: 'themes' } },
        segments: {
          menuA: { template: 'A {{ menu "applyTheme" "▸" "▾" }}' },
          menuB: { template: 'B {{ menu "applyTheme" "▸" "▾" }}' },
        },
        presets: {
          a: { root: { h: [{ seg: 'menuA', id: 'picker' }] } },
          b: { root: { h: [{ seg: 'menuB', id: 'picker' }] } },
        },
      }`,
      ALLOWED,
    );
    // Each preset's tree holds its own placement, so each mints its own state.
    const inA = menuKeyOf("menuA", "applyTheme", "picker", "a");
    const inB = menuKeyOf("menuB", "applyTheme", "picker", "b");
    expect(config.variables[inA]).toBeDefined();
    expect(config.variables[inB]).toBeDefined();
    expect(inA).not.toBe(inB);
  });

  test("two placements of a keyed menu share the open state its key names", () => {
    const config = parseAndValidate(
      "<test>",
      `{
        actions: { applyTheme: { set: 'theme', from: 'themes' } },
        segments: { picker: { template: 'T {{ menu "applyTheme" "▸" "▾" (dict "key" "k") }}' } },
        root: { h: ['picker', { seg: 'picker', id: 'picker-2' }] },
      }`,
      ALLOWED,
    );
    expect(config.variables["menus._k"]).toBeDefined();
  });

  test("edit mode labels each placement with its id", () => {
    const config = parseAndValidate("<test>", CLOCK_SRC, ALLOWED);
    expect(config.segments["edit.label:utcClock:clock"]?.template).toBe(
      '{{ "utcClock" }}',
    );
    expect(config.segments["edit.label:clock:clock"]?.template).toBe(
      '{{ "clock" }}',
    );
    expect(arrangedSegment("edit.label:utcClock:clock")).toBe("clock");
  });
});

// Every refusal names what is wrong and where.
describe("load errors", () => {
  const withSegment = (settings: string, root: string, template = "x") => `{
    segments: { s: { template: '${template}', settings: { ${settings} } } },
    root: ${root},
  }`;
  const BOOL = `on: { label: 'On', domain: 'bool', default: false }`;
  const refusal = (src: string): string => {
    try {
      parseAndValidate("<test>", src, ALLOWED);
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      return (e as ConfigError).message;
    }
    throw new Error("expected a ConfigError");
  };

  test("two placements sharing an id", () => {
    const shared = withSegment(BOOL, `{ h: ['s', 's'] }`);
    expect(refusal(shared)).toContain(`root has 2 placements with the id "s"`);
    // The same file says the same thing at every load.
    expect(refusal(shared)).toBe(refusal(shared));
    expect(
      refusal(
        withSegment(
          BOOL,
          `{ h: [{ seg: 's', id: 'a' }, { seg: 's', id: 'a' }] }`,
        ),
      ),
    ).toContain(`root has 2 placements with the id "a"`);
  });

  test("a placement setting its segment does not declare", () => {
    expect(
      refusal(
        withSegment(BOOL, `{ h: [{ seg: 's', settings: { off: true } }] }`),
      ),
    ).toContain(
      `placement "s" of segment "s" sets "off", which segment "s" does not declare (it has: on, theme, effect, variation, shade, paletteStyle, leftEndcap, rightEndcap, seam)`,
    );
  });

  test.each([
    [BOOL, `{ on: 'yes' }`, `sets "on" to "yes", but it must be true or false`],
    [
      `zone: { label: 'Zone', domain: ['local', 'utc'], default: 'local' }`,
      `{ zone: 'mars' }`,
      `sets "zone" to "mars", but it must be one of "local", "utc"`,
    ],
    [
      `n: { label: 'N', domain: { min: 1, max: 3 }, default: 1 }`,
      `{ n: 4 }`,
      `sets "n" to 4, but it must be an integer from 1 to 3`,
    ],
  ])("a placement value outside its domain (%s)", (decl, values, message) => {
    expect(
      refusal(withSegment(decl, `{ h: [{ seg: 's', settings: ${values} }] }`)),
    ).toContain(message);
  });

  test("a template reading a setting its segment does not declare", () => {
    expect(
      refusal(withSegment(BOOL, `{ h: ['s'] }`, "{{ .settings.off }}")),
    ).toContain(
      `Template reads ".settings.off", but segment "s" has no setting "off" (it has: on, theme, effect, variation, shade, paletteStyle, leftEndcap, rightEndcap, seam)`,
    );
  });

  test.each([
    [
      `on: { label: 'On', domain: 'bool', default: 'no' }`,
      `default must be true or false, got "no"`,
    ],
    [
      `on: { label: 'On', domain: [], default: 'a' }`,
      `a list domain must be a non-empty list of words`,
    ],
    [
      `on: { label: 'On', domain: { min: 3, max: 1 }, default: 2 }`,
      `a range domain is { min, max, step?, atLeast? } with integers min ≤ max`,
    ],
    [
      `on: { domain: 'bool', default: true }`,
      `a setting needs a one-line, non-empty "label"`,
    ],
    [
      `on: { label: 'a\\nb', domain: 'bool', default: true }`,
      `a setting needs a one-line, non-empty "label"`,
    ],
    [
      `on: { label: 'On', domain: ['', 'a'], default: 'a' }`,
      `a list domain's words must be non-empty, slash-free, and newline-free`,
    ],
    [
      `on: { label: 'On', domain: ['a/b', 'a'], default: 'a' }`,
      `a list domain's words must be non-empty, slash-free, and newline-free`,
    ],
    [
      `'show-hash': { label: 'Hash', domain: 'bool', default: true }`,
      `setting name "show-hash" is read as .settings.show-hash`,
    ],
  ])("a malformed declaration: %s", (decl, message) => {
    expect(refusal(withSegment(decl, `{ h: ['s'] }`))).toContain(message);
  });

  test("a variable stored under `settings`", () => {
    expect(
      refusal(`{
        variables: { 'settings.x': { kind: 'literal', value: 'v' } },
        segments: { s: { template: 'x' } },
        root: { h: ['s'] },
      }`),
    ).toContain(`variable "settings.x" is named under "settings"`);
  });

  test("the settings menu's old anchor name matches no declared segment", () => {
    expect(
      refusal(`{
        segments: { s: { template: 'x' } },
        root: { h: ['settings.menu', 's'] },
      }`),
    ).toContain(`root entry "settings.menu" does not match any declared segment`);
  });

  test("a placement id holding the layout-op delimiter", () => {
    expect(
      refusal(withSegment(BOOL, `{ h: [{ seg: 's', id: 'a:b' }] }`)),
    ).toContain(
      `a placement "id" must be non-empty, slash-free, newline-free, and colon-free`,
    );
  });

  test.each(["candybar.save", "edit.live", "groups.x", "menus.x"])(
    "a placement id %s in a namespace synthesis mints its own under",
    (id) => {
      expect(
        refusal(withSegment(BOOL, `{ h: [{ seg: 's', id: '${id}' }] }`)),
      ).toContain(
        `outside the reserved "groups.", "menus.", "menupages.", "edit.", "candybar." namespaces`,
      );
    },
  );
});

describe("edit mode addresses placements by id", () => {
  const tree = (...ids: [string, string?][]): LayoutNode => ({
    kind: "container",
    direction: "horizontal",
    children: ids.map(([name, id]) => ({
      kind: "segment",
      name,
      ...(id && { id }),
    })),
  });

  // A suffix source that hands out the given suffixes in order, and fails
  // loudly once it has none left.
  const suffixes =
    (...xs: string[]) =>
    (): string => {
      const next = xs.shift();
      if (next === undefined) throw new Error("the test's suffixes ran out");
      return next;
    };

  test("an insertion always mints an explicit id — the segment's name and a fresh suffix — so a placement added after another went away never takes its id", () => {
    expect(
      mintPlacement("git", "dir", [tree(["dir"])], suffixes("a1")),
    ).toEqual({
      seg: "git",
      id: "git-a1",
    });
  });

  test("an insertion's id is free in every tree holding its anchor, since the layer it writes can reach other presets", () => {
    expect(
      mintPlacement(
        "git",
        "dir",
        [tree(["dir"], ["git", "git-a1"]), tree(["dir"], ["git", "git-b2"])],
        suffixes("a1", "b2", "c3"),
      ),
    ).toEqual({ seg: "git", id: "git-c3" });
    // A tree without the anchor never receives the insertion.
    expect(
      mintPlacement(
        "git",
        "dir",
        [tree(["dir"]), tree(["git", "git-a1"])],
        suffixes("a1"),
      ),
    ).toEqual({ seg: "git", id: "git-a1" });
  });

  const FILE = `{
  root: { h: ["dir", "git", { seg: "git", id: "gitFull" }] },
}
`;

  test("remove takes out the placement with that id, not the first of its segment", () => {
    expect(removeSegmentRef(FILE, ["root"], "gitFull")).toBe(`{
  root: { h: ["dir", "git"] },
}
`);
  });

  test("insert writes a minted id as { seg, id }", () => {
    expect(
      insertSegmentRef(
        FILE,
        ["root"],
        { seg: "git", id: "git-2" },
        "dir",
        "after",
      ),
    ).toBe(`{
  root: { h: ["dir", { seg: "git", id: "git-2" }, "git", { seg: "git", id: "gitFull" }] },
}
`);
  });
});
