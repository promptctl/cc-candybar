// The tmux pane can draw the bar while Claude Code shows a handoff row.

import { effectsUrl, VERB_RESET_CONFIG } from "../../src/click/wire";
import { hrefOfDrawnLink } from "../../src/render/drawn-link";
import { declaredLane } from "../../src/config/effective-globals";
import type { EffectiveGlobals } from "../../src/config/effective-globals";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { mergeWithDefault } from "../../src/config/loader/merge";
import {
  handedOffTo,
  HANDOFF_BUTTON,
  laneDefaultsAfterReset,
  laneHandoff,
} from "../../src/renderer/lane-handoff";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import {
  drawingRenderer,
  LANE_NAMES,
  RENDERER_NAMES,
  RENDERERS,
} from "../../src/config/lanes";

const S1 = sessionIdOf("s1");

const effective = (
  globals: Partial<Record<string, unknown>>,
): EffectiveGlobals =>
  ({
    renderer: "native",
    windowPlacement: "inset",
    ...globals,
  }) as unknown as EffectiveGlobals;

// [LAW:behavior-not-structure] What each renderer asks the host for: the one
// lane that draws it, with the window's placement beside the window alone.
test.each([
  ["native", { lane: null }],
  ["juiced", { lane: "statusline" }],
  ["tmux", { lane: "pane" }],
  ["web", { lane: "window", windowPlacement: "docked", engine: "webkit" }],
])("the %s renderer declares exactly its own lane", (renderer, declared) => {
  expect(
    declaredLane(effective({ renderer, windowPlacement: "docked" })),
  ).toEqual(declared);
});

test.each(["native", "juiced", "tmux"] as const)("the %s output can select WebKit", (renderer) => {
  expect(declaredLane(effective({renderer, [`${renderer}Engine`]: "webkit"})))
    .toEqual({lane:RENDERERS[renderer].lane, engine:"webkit"});
});

// Only a drawing tmux pane takes the bar from the statusline: the window lies
// over the statusline Claude Code still draws, and the juiced statusline is the
// statusline.
test.each(
  RENDERER_NAMES.flatMap((renderer) =>
    LANE_NAMES.map((following) => [renderer, following] as const),
  ),
)("renderer %s followed on %s hands off only a followed pane", (renderer, following) => {
  const declared = declaredLane(effective({ renderer }));
  expect(handedOffTo(declared, new Set([following]))).toBe(
    renderer === "tmux" && following === "pane" ? "pane" : null,
  );
});

// [LAW:behavior-not-structure] The renderer drawing the session, whose speed
// the bar animates at: the chosen one while its own lane draws, and the native
// statusline whenever it does not, whichever other lanes draw.
test.each(
  RENDERER_NAMES.flatMap((renderer) =>
    [[], ...LANE_NAMES.map((lane) => [lane])].map(
      (following) => [renderer, following] as const,
    ),
  ),
)("renderer %s with %j drawing is drawn by its own renderer only while its lane draws", (renderer, following) => {
  const { lane } = RENDERERS[renderer];
  expect(
    drawingRenderer(declaredLane(effective({ renderer })), new Set(following)),
  ).toBe(lane !== null && following.includes(lane) ? renderer : "native");
});

describe("laneHandoff", () => {
  test("is one row holding the button alone", () => {
    const row = laneHandoff(S1, ["user"], "pane", "native");
    expect(row.lines).toHaveLength(1);
    expect(row.lines[0]!.map((span) => span.text)).toEqual([HANDOFF_BUTTON]);
  });

  test("its button resets the renderer", () => {
    const row = laneHandoff(S1, ["user"], "pane", "native");
    expect(hrefOfDrawnLink(row.lines[0]![0]!.link!)).toBe(
      effectsUrl([
        {
          verb: VERB_RESET_CONFIG,
          args: ["s1", "user", "renderer"],
        },
      ]),
    );
  });

  // The way out of a pane holds however this person saved the renderer, and
  // leaves the project's checked-in file alone.
  test("its button resets the renderer in this person's own layers, never the project's", () => {
    const row = laneHandoff(S1, ["user", "project", "local"], "pane", "native");
    expect(hrefOfDrawnLink(row.lines[0]![0]!.link!)).toBe(
      effectsUrl(
        (["user", "local"] as const).map((layer) => ({
          verb: VERB_RESET_CONFIG,
          args: ["s1", layer, "renderer"],
        })),
      ),
    );
  });

  test("a checked-in tmux pane survives resetting personal layers", () => {
    const project = { globals: { renderer: "tmux" as const } };
    const config = mergeWithDefault(project, DEFAULT_DSL_CONFIG);
    const remaining = laneDefaultsAfterReset(
      config,
      DEFAULT_DSL_CONFIG,
      project,
    ).get("default");
    expect(remaining).toBe("tmux");
    const row = laneHandoff(
      S1,
      ["user", "project", "local"],
      "pane",
      remaining!,
    );
    expect(row.lines[0]![0]).toMatchObject({
      text: "tmux pane stays chosen by its config",
      link: null,
    });
  });

  test("with nothing checked in, the reset returns the native statusline", () => {
    const config = mergeWithDefault({}, DEFAULT_DSL_CONFIG);
    expect(
      laneDefaultsAfterReset(config, DEFAULT_DSL_CONFIG, {}).get("default"),
    ).toBe("native");
  });

  test("an unavailable personal layer has no reset link", () => {
    const row = laneHandoff(S1, ["project"], "pane", "native");
    expect(row.lines[0]![0]).toMatchObject({
      text: "No writable personal config layer for the pane",
      link: null,
    });
  });
});
