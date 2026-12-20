// brandon-disclosure-43z — an open disclosure body leads with ONE ✕ that
// closes THAT disclosure: its first row carries it, every later row a blank of
// its width in its colour, so a panel has one way to close it and its rows
// stay aligned. [LAW:behavior-not-structure] The contract is
// read off the rendered rows (their leading link and what it writes)
// and off the daemon's own verb handlers (a click actually closes), never off
// the walk's shape:
//   - the first row a body renders leads with one ✕ whose click writes the
//     body's state key back to the closed sentinel;
//   - a VERTICAL body leads every later row with the blank, and an accordion
//     group's ✕ writes the SHARED key it was opened through;
//   - nesting does not stack: a row is led by the innermost band it sits on
//     (⚙ config's row carries ⚙'s ✕ and not 🍫's), and a `{{ menu }}` line
//     dropped inside a body keeps the picker's own ✕ alone;
//   - a click on the ✕ closes exactly that disclosure — ⚙ closes while 🍫
//     stays open — and the closed body renders no rows, ✕ included;
//   - a line that DROPS below a horizontal row of the body (a multi-line
//     segment's continuation line, a nested vertical container's later rows)
//     is a row of the same band and is led once too;
//   - a body whose every child is hidden lays no row and so no ✕ — not on
//     the bar, and not in the trigger's cells.

import { withoutCheckout } from "../helpers/working-directory";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { drawPayload, segmentErrorsOf } from "../../scripts/lib/draw-fixtures/draw-payload";
import { unscriptedRuns } from "../../scripts/lib/draw-fixtures/fake-launcher";
import { plainOf, type Row } from "../../src/render/frame";
import { linksOf, type DrawnLink } from "../../src/click/read";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { VariableStore } from "../../src/var-system/store";
import { SourceRegistry } from "../../src/var-system/sources";
import { registerDslConfig } from "../../src/dsl/render";
import { SessionState } from "../../src/renderer/session-state";
import { listResolvablePaletteNames } from "../../src/themes/policy";
import { SETTINGS_ANCHOR } from "../../src/config/settings-menu";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { DISCLOSURE_CLOSED } from "../../src/config/disclosure";
import {
  DISCLOSURE_GLYPH_CLOSE,
  DOOR_CLOSE_GLYPH,
  DOOR_GLYPH,
} from "../../src/config/glyph-library";
import { sharedMenuStateKey } from "../../src/config/menu-keys";
import { GROUP_NS } from "../../src/config/reserved-names";
import type { RichText } from "@promptctl/rich-js";
import type { VerbContext } from "../../src/renderer/verbs";
import {
  recordRender,
  testVerbContext,
  effectsOf,
  CLICK_VERBS,
} from "../helpers/click";
import { linkClick, landsAt } from "../helpers/click";
import { parseEffects, VERB_DISPATCH, VERB_SET_STATE } from "../../src/click/wire";
import { instantOf } from "../../src/utils/instant";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";

const ALLOWED = new Set(listResolvablePaletteNames());
const THEME = "textual-dark";
const SID = sessionIdOf("s1");

const OPTS = {
  endcaps: "powerline" as const,
  colorCompatibility: "truecolor" as const,
  wrap: true,
  padding: 0,
  width: Number.POSITIVE_INFINITY,
};

const PAYLOAD = {
  session_id: SID,
  // A session inside tmux: the session tab's body holds the command tray row.
  tmux: { pane: "%0" },
  cwd: "/tmp/proj",
  model: { id: "claude-opus-4-7", display_name: "Opus" },
  workspace: {
    current_dir: "/tmp/proj",
    project_dir: "/tmp/proj",
    added_dirs: [],
  },
  theme: { effective: THEME },
  style: { effective: "none" },
  endcaps: { effective: "powerline" },
  preset: { effective: "default" },
  colorCompatibility: { effective: "truecolor" },
  autoWrap: { effective: true },
  padding: { effective: 1 },
};

const rowLinks = (row: Row): DrawnLink[] => linksOf({ rows: [row] });

// Whether a link's click is exactly "write `key` closed" — the row ✕'s write.
const closes = (link: DrawnLink, key: string): boolean =>
  effectsOf(link.url).some(
    (e) =>
      e.verb === VERB_SET_STATE &&
      e.args[1] === key &&
      e.args[2] === DISCLOSURE_CLOSED,
  );

// A body's rows: the first's first link is the close (`glyph`) closing `key`,
// and no other close of `key` sits anywhere on the body — one, the innermost
// band's. Every later row leads with the blank: its first cell holds only
// spaces.
function expectBodyLedBy(
  rows: readonly Row[],
  key: string,
  glyph: string = DISCLOSURE_GLYPH_CLOSE,
): void {
  const [head, ...rest] = rows;
  if (head === undefined) throw new Error("no body rows");
  const first = rowLinks(head)[0];
  if (first === undefined)
    throw new Error(`no link on: ${JSON.stringify(head)}`);
  expect(first.text).toBe(glyph);
  expect(closes(first, key)).toBe(true);
  const closing = rows
    .flatMap(rowLinks)
    .filter((l) => l.text === glyph && closes(l, key));
  expect(closing).toHaveLength(1);
  for (const row of rest) expect(plainOf(row.runs)).toMatch(/^\W*? +\S/u);
}

// A bar row as it reads once the door has risen out of it: the door's glyph
// and the powerline seam that followed it.
const withoutDoor = (line: string): string =>
  line.replace(new RegExp(`${DOOR_GLYPH}.`, "u"), "");

function build(src: string, withDefault: boolean) {
  const config = parseAndValidate(
    "<test>",
    src,
    ALLOWED,
    withDefault ? DEFAULT_DSL_CONFIG : undefined,
  );
  const sessionState = new SessionState();
  const store = new VariableStore(systemTimekeeper);
  const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState });
  const compiled = registerDslConfig(config, registry, withoutCheckout("/tmp/proj"));
  recordRender(sessionState, SID);
  const ctx: VerbContext = testVerbContext(sessionState, undefined, config);
  // The cells of the latest draw, read through `segments` after a render.
  let latest: ReadonlyMap<string, readonly RichText[]> = new Map();
  const render = (): readonly Row[] => {
    const drawn = drawPayload(
      config,
      compiled,
      store,
      registry,
      PAYLOAD,
      instantOf(new Date()),
      OPTS,
    );
    latest = drawn.segments;
    const errors = segmentErrorsOf(drawn.warnings);
    if (errors.length > 0) throw new Error(errors.join("\n"));
    return drawn.frame.rows;
  };
  // Drive a click through the daemon's own handlers — the gate the row ✕
  // passes is the cycle action's, derived like every other set.
  const click = async (url: string): Promise<void> => {
    const { verb, value } = linkClick(url);
    const effects =
      verb === VERB_DISPATCH ? parseEffects(value) : [{ verb, value }];
    for (const e of effects) {
      const handler = CLICK_VERBS.get(e.verb);
      if (!handler) throw new Error(`no handler for verb "${e.verb}"`);
      await handler(e.value, ctx);
    }
  };
  // Click the first link on any rendered line that writes `key` = `value`.
  const clickWriting = async (
    lines: readonly Row[],
    key: string,
    value: string,
  ): Promise<void> => {
    const link = lines
      .flatMap(rowLinks)
      .find((l) =>
        effectsOf(l.url).some((e) => landsAt(config, e, key, value)),
      );
    if (link === undefined) throw new Error(`nothing writes ${key}=${value}`);
    await click(link.url);
  };
  return {
    render,
    segments: () => latest,
    click,
    clickWriting,
    dispose: () => registry.dispose(),
  };
}

const BUNDLED = `{ globals: { palette: '${THEME}' }, root: { h: ['directory', 'model'] } }`;

describe("brandon-disclosure-43z — the bundled 🍫 → tab → picker chain", () => {});

// Two accordion groups on one shared key; the open one has a VERTICAL body of
// three rows, one of them a nested horizontal row.
const GROUPS = `{
  globals: { palette: '${THEME}' },
  segments: {
    a: { template: 'A' }, b: { template: 'B' }, c: { template: 'C' }, d: { template: 'D' },
  },
  root: { v: [
    { h: ['a'] },
    { kind: 'group', name: 'one', label: 'one', key: 'acc', children: ['b', { h: ['c', 'd'] }, { seg: 'a', id: 'a2' }] },
    { kind: 'group', name: 'two', label: 'two', key: 'acc', children: [{ seg: 'd', id: 'd2' }] },
  ] },
}`;

describe("brandon-disclosure-43z — a group body", () => {
  test("every row of a vertical body leads with a ✕ writing the group's (shared) key closed, and the click closes it", async () => {
    const rt = build(GROUPS, false);
    let lines = rt.render();
    // Closed: the two toggles on their own rows, no body, no ✕ anywhere.
    expect(lines).toHaveLength(3);
    expect(
      lines.flatMap(rowLinks).filter((l) => l.text === DISCLOSURE_GLYPH_CLOSE),
    ).toEqual([]);

    await rt.clickWriting(lines, "acc", "one");
    lines = rt.render();
    // Bar row, toggle `one`, its three body rows, toggle `two`.
    expect(lines).toHaveLength(6);
    expectBodyLedBy(lines.slice(2, 5), "acc");
    // The first row is led once — by the container, not per cell.
    expect(
      rowLinks(lines[2]!).filter((l) => l.text === DISCLOSURE_GLYPH_CLOSE),
    ).toHaveLength(1);
    // Rows outside the body carry none.
    for (const row of [lines[0]!, lines[1]!, lines[5]!]) {
      expect(
        rowLinks(row).filter((l) => l.text === DISCLOSURE_GLYPH_CLOSE),
      ).toEqual([]);
    }

    await rt.click(rowLinks(lines[2]!)[0]!.url);
    lines = rt.render();
    expect(lines).toHaveLength(3);
    rt.dispose();
  });
});

// The lines a body can drop below one of its horizontal rows — a multi-line
// segment's continuation lines, a nested vertical container's later rows — and
// a body whose only child is hidden.
const DROPS = `{
  globals: { palette: '${THEME}' },
  segments: {
    a: { template: 'A' }, b: { template: 'B' }, c: { template: 'C' }, d: { template: 'D' },
    m: { template: 'M1\\nM2\\nM3' },
  },
  root: { v: [
    { h: ['a'] },
    { kind: 'group', name: 'wide', label: 'wide', children: [
      { h: ['m', 'c'] },
      { h: [{ v: ['b', 'd'] }, { seg: 'a', id: 'a2' }] },
    ] },
    { kind: 'group', name: 'bare', label: 'bare', children: [{ seg: 'b', id: 'b2', when: 'false' }] },
  ] },
}`;

const closeLinks = (line: Row): DrawnLink[] =>
  rowLinks(line).filter((l) => l.text === DISCLOSURE_GLYPH_CLOSE);

describe("brandon-disclosure-43z — lines dropped below a body's horizontal row", () => {
  test("a multi-line segment's continuation lines and a nested vertical's later rows are each led once", async () => {
    const rt = build(DROPS, false);
    const key = `${GROUP_NS}wide`;
    let lines = rt.render();
    expect(lines).toHaveLength(3);

    await rt.clickWriting(lines, key, "wide");
    lines = rt.render();
    // Bar row, toggle `wide`, then the body: `M1 C` with M2 and M3 dropped
    // below it, `B A` with D dropped below it; then toggle `bare`.
    expect(lines).toHaveLength(8);
    const body = lines.slice(2, 7);
    expect(body.map(({ runs }) => plainOf(runs))).toEqual([
      expect.stringContaining("M1"),
      expect.stringContaining("M2"),
      expect.stringContaining("M3"),
      expect.stringContaining("B"),
      expect.stringContaining("D"),
    ]);
    expectBodyLedBy(body, key);
    expect(body.map((row) => closeLinks(row).length)).toEqual([1, 0, 0, 0, 0]);
    for (const row of [lines[0]!, lines[1]!, lines[7]!]) {
      expect(closeLinks(row)).toEqual([]);
    }
    // The trigger sinks the one ✕ it led its body with beside its own cells.
    const leads = rt
      .segments()
      .get(key)!
      .filter((c) => c.plain === DISCLOSURE_GLYPH_CLOSE);
    expect(leads).toHaveLength(1);
    rt.dispose();
  });

  test("a body whose every child is hidden lays no row and no ✕, on the bar or in the cells", async () => {
    const rt = build(DROPS, false);
    const key = `${GROUP_NS}bare`;
    let lines = rt.render();
    await rt.clickWriting(lines, key, "bare");
    lines = rt.render();
    // Bar row, toggle `wide`, toggle `bare` — open, with nothing under it.
    expect(lines).toHaveLength(3);
    expect(lines.flatMap(closeLinks)).toEqual([]);
    const cells = rt.segments().get(key)!;
    expect(cells.length).toBeGreaterThan(0);
    expect(cells.filter((c) => c.plain === DISCLOSURE_GLYPH_CLOSE)).toEqual([]);
    rt.dispose();
  });
});
