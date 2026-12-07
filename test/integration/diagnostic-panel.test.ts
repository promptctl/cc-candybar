import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { effectsOf, linksOf } from "../../src/click/read";
import { aboutKind } from "../../src/config/about";
import { DIAGNOSTICS_VIEWING } from "../../src/config/door";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import {
  collectDiagnostics,
  diagnosticPanel,
  diagnosticSpan,
  handoffRows,
  HANDOFF_SEVERITY,
  diagnosticsProjection,
  viewedIndex,
} from "../../src/render/diagnostics";
import { plainOf } from "../../src/render/frame";
import { SessionState } from "../../src/renderer/session-state";
import type { Instant, Tick } from "../../src/utils/instant";
import {
  clickActing,
  testVerbContext,
  recordRender,
  verbContextWith,
} from "../helpers/click";

const sid = sessionIdOf("scroll");
const geometry = {
  width: 88,
  rows: 4,
  colorCompatibility: "truecolor",
} as const;

function reader(count: number, maxLines = 4, width = 88) {
  const message = Array.from(
    { length: count },
    (_, i) => `line ${i + 1}.`,
  ).join("\n");
  const list = collectDiagnostics(
    sid,
    "request",
    [
      {
        level: "error",
        about: aboutKind("load"),
        text: message,
        copy: message,
      },
    ],
    [],
  );
  const state = new SessionState();
  state.take(sid, null, null);
  state.set(sid, DIAGNOSTICS_VIEWING, diagnosticsProjection(list).open);
  let tick = 100;
  recordRender(state, sid);
  const ctx = verbContextWith(
    testVerbContext(
      state,
      undefined,
      parseAndValidate("<test>", "{}", undefined, DEFAULT_DSL_CONFIG),
    ),
    { tick: () => tick },
  );
  const draw = () =>
    diagnosticPanel(
      list,
      viewedIndex(state.get(sid, DIAGNOSTICS_VIEWING), list)!,
      sid,
      "request",
      { ...geometry, width, rows: maxLines },
      { at: (2000 + tick) as Instant, tick: tick as Tick },
    );
  const links = () => linksOf(draw());
  const click = async (label: string, occurrence = 0) => {
    const target = links().filter((link) => link.text === label)[occurrence];
    if (!target)
      throw new Error(
        `absent control ${label}: ${links()
          .map((link) => link.text)
          .join(", ")}`,
      );
    await clickActing(target.url, ctx);
  };
  const activate = (url: string) => clickActing(url, ctx);
  const indicator = linksOf({
    rows: handoffRows(
      { severity: HANDOFF_SEVERITY, lines: [[diagnosticSpan("bar", null)]] },
      list,
      sid,
      geometry,
    ),
  }).find(({ text }) => text.startsWith("⚠"))!;
  return {
    draw,
    links,
    click,
    activate,
    indicator,
    pass: (seconds: number) => {
      tick += seconds;
    },
  };
}

test("the arrows page, the track jumps, and short text has a dim inert gutter", async () => {
  const short = reader(3);
  expect(short.draw().rows).toHaveLength(3);
  for (const row of short.draw().rows) {
    const gutter = row.runs.at(-1)!;
    expect(gutter.attrs).toContain("dim");
    expect(gutter.link).toBeUndefined();
  }
  const panel = reader(10);
  expect(panel.draw().rows).toHaveLength(4);
  expect(
    panel.links().some(({ text }) => text === "▲" || text === "return to top"),
  ).toBe(false);
  await panel.click("▼");
  expect(plainOf(panel.draw().rows[0]!.runs)).toContain("line 5.");
  await panel.click("▲");
  expect(panel.draw().top.line).toBe(0);
  const tall = reader(40, 5);
  await tall.click("│", 1);
  expect(tall.draw().top.line).toBe(18);
  await tall.click("return to top");
  await tall.click("│", 2);
  expect(plainOf(tall.draw().rows.at(-1)!.runs)).toContain("line 40.");
  expect(tall.links().some(({ text }) => text === "▼")).toBe(false);
});

test("auto-scroll starts at click time and stops checked; reopening the same message starts fresh", async () => {
  const panel = reader(10);
  const held = panel.links().find(({ text }) => text === "☐ auto-scroll")!;
  panel.pass(14);
  expect(effectsOf(held.url)[0]!.verb).toBe("scroll-diagnostic");
  await panel.activate(held.url);
  expect(panel.draw().top.line).toBe(0);
  expect(panel.draw().nextChange).toBe(2115);
  panel.pass(1);
  expect(panel.draw().top.line).toBe(1);
  await panel.click("normal");
  panel.pass(1);
  expect(panel.draw().top.line).toBe(1);
  panel.pass(1);
  expect(panel.draw().top.line).toBe(2);
  panel.pass(80);
  expect(panel.draw().top.line).toBe(6);
  expect(panel.draw().nextChange).toBe(Infinity);
  expect(panel.links().some(({ text }) => text === "☑ auto-scroll")).toBe(true);
  await panel.click("✕");
  await expect(panel.activate(held.url)).rejects.toThrow(/no longer open/u);
  await panel.activate(panel.indicator.url);
  expect(panel.draw().top.line).toBe(0);
  expect(panel.draw().nextChange).toBe(Infinity);
});

test("a narrow diagnostic panel keeps complete controls wherever they fit", () => {
  for (const [width, rows] of [
    [11, 4],
    [15, 1],
  ]) {
    const panel = reader(15, rows, width);
    expect(panel.links().some(({ text }) => text === "⧉")).toBe(true);
    expect(plainOf(panel.draw().rows.at(-1)!.runs)).toContain("[1/1]");
  }
  expect(
    reader(15, 3, 4)
      .links()
      .some(({ text }) => text === "✕"),
  ).toBe(true);
  expect(plainOf(reader(15, 4, 10).draw().rows.at(-1)!.runs)).not.toMatch(
    /\[1\/1[^\]]/u,
  );
});
