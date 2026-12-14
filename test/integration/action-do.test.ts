// [LAW:verifiable-goals] brandon-settings-menu-92b: a `do` action fires several
// declared actions from one click. Driven through the real loader, the real
// spine (registerDslConfig + drawDsl), and the real set-state gate derived
// from the config, so "the gate admits it" is measured, not assumed.

import { withoutCheckout } from "../helpers/working-directory";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { drawPayload } from "../../scripts/lib/draw-fixtures/draw-payload";
import { unscriptedRuns } from "../../scripts/lib/draw-fixtures/fake-launcher";
import { textOf } from "../../src/render/frame";
import { linkUrls } from "../helpers/frame";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { VariableStore } from "../../src/var-system/store";
import { SourceRegistry } from "../../src/var-system/sources";
import { registerDslConfig } from "../../src/dsl/render";
import { SessionState } from "../../src/renderer/session-state";
import { listResolvablePaletteNames } from "../../src/themes/policy";
import { ConfigError } from "../../src/config/dsl-loader";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import {
  effectsOf,
  clickUrl,
  recordRender,
  testVerbContext,
} from "../helpers/click";
import { instantOf } from "../../src/utils/instant";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";

const S1 = sessionIdOf("s1");

const ALLOWED = new Set(listResolvablePaletteNames());
const OPTS = {
  endcaps: "powerline" as const,
  colorCompatibility: "truecolor" as const,
  wrap: true,
  padding: 0,
  width: Number.POSITIVE_INFINITY,
};
const PAYLOAD = { session_id: "s1", workspace: { current_dir: "/tmp/proj" } };

// A config of one segment, `bar`, over the given actions and template.
function config(actions: string, template: string): string {
  return `{
    variables: {
      panel: { kind: 'state', key: 'panel', default: 'open' },
      focus: { kind: 'state', key: 'focus', default: 'off' },
    },
    actions: { ${actions} },
    segments: { bar: { template: '${template}', fg: 'foreground' } },
    root: 'bar',
  }`;
}

function runtime(src: string) {
  const cfg = parseAndValidate("<user>", src, ALLOWED, DEFAULT_DSL_CONFIG);
  const sessionState = new SessionState();
  const store = new VariableStore(systemTimekeeper);
  const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState });
  const compiled = registerDslConfig(cfg, registry, withoutCheckout("/tmp/proj"));
  recordRender(sessionState, S1);
  return {
    sessionState,
    render: () => drawPayload(cfg, compiled, store, registry, PAYLOAD, instantOf(new Date()), OPTS).frame,
    click: async (url: string) =>
      await clickUrl(url, testVerbContext(sessionState, undefined, cfg)),
  };
}

const FOCUS_AND_CLOSE = `
  toggleFocus: { set: 'focus', cycle: ['off', 'on'] },
  closePanel: { set: 'panel', to: 'closed' },
  focusAndClose: { do: ['toggleFocus', 'closePanel'] },`;

describe("do: several declared actions, one click", () => {
  test("the head is the face; every member's write lands, through the derived gate", async () => {
    const rt = runtime(
      config(FOCUS_AND_CLOSE, '{{ action "focusAndClose" "◎ focus" "◉ unfocus" }}'),
    );
    const out = rt.render();
    // The head is a two-member cycle, so the `do` shows its per-member display.
    expect(textOf(out)).toContain("◎ focus");
    const [url] = linkUrls(out).filter((u) => u.includes("toggleFocus"));
    // Members' effects, head first; the daemon joins the adjacent session
    // writes into one batch (test/integration/click-wire.test.ts pins that).
    expect(effectsOf(url!)).toEqual([
      { verb: "ring-state", args: ["s1", "toggleFocus", "1", "", "[]"] },
      { verb: "set-state", args: ["s1", "panel", "closed"] },
    ]);
    await rt.click(url!);
    expect(rt.sessionState.get(S1, "focus")).toBe("on");
    expect(rt.sessionState.get(S1, "panel")).toBe("closed");
    // The head's current state drives the next display and the next write.
    const next = rt.render();
    expect(textOf(next)).toContain("◉ unfocus");
  });

  test.each([
    ["an ask-save head", "ask", "project"],
    ["a fixed-layer follower", "local", "local"],
  ])("draws %s with the intended layer", (_label, layer, expected) => {
    const members = layer === "ask" ? "'keep', 'close'" : "'close', 'keep'";
    const bound = layer === "ask" ? ' "project"' : "";
    const rt = runtime(
      config(
        `keep: { save: true, layer: '${layer}' },
         close: { set: 'panel', to: 'closed' },
         combined: { do: [${members}] },`,
        `{{ action "combined" "combine"${bound} }}`,
      ),
    );
    const actions = linkUrls(rt.render()).map(effectsOf);
    const combined = actions.find((steps) => steps.some(({ verb }) => verb === "save"));
    expect(combined).toEqual(
      layer === "ask"
        ? [
            { verb: "save", args: ["s1", expected] },
            { verb: "set-state", args: ["s1", "panel", "closed"] },
          ]
        : [
            { verb: "set-state", args: ["s1", "panel", "closed"] },
            { verb: "save", args: ["s1", expected] },
          ],
    );
  });

  test("a {{ menu }} over a do headed by an option action: each pick also fires the rest", async () => {
    const rt = runtime(
      config(
        `pickTheme: { set: 'theme', from: 'themes' },
         closePanel: { set: 'panel', to: 'closed' },
         pickAndClose: { do: ['pickTheme', 'closePanel'] },`,
        '{{ menu "pickAndClose" "▸" "▾" }}',
      ),
    );
    // The menu's own trigger: its click leads with the menu's state key.
    const trigger = linkUrls(rt.render()).find((u) =>
      String(effectsOf(u)[0]?.args[1]).startsWith("menus."),
    );
    await rt.click(trigger!);
    const dracula = linkUrls(rt.render()).find((u) =>
      effectsOf(u).some((e) => e.args[2] === "dracula"),
    );
    expect(effectsOf(dracula!)).toEqual([
      { verb: "set-state", args: ["s1", "theme", "dracula"] },
      { verb: "set-state", args: ["s1", "panel", "closed"] },
    ]);
    await rt.click(dracula!);
    expect(rt.sessionState.get(S1, "theme")).toBe("dracula");
    expect(rt.sessionState.get(S1, "panel")).toBe("closed");
  });
});

describe("do: load errors", () => {
  const loadError = (actions: string): string => {
    try {
      parseAndValidate(
        "<user>",
        config(actions, "x"),
        ALLOWED,
        DEFAULT_DSL_CONFIG,
      );
    } catch (e) {
      if (e instanceof ConfigError) return e.message;
      throw e;
    }
    throw new Error("expected a load error");
  };

  test.each([
    ["one member", `a: { set: 'panel', to: 'closed' }, d: { do: ['a'] },`, "do must list at least two action names"],
    ["an unknown member", `a: { set: 'panel', to: 'closed' }, d: { do: ['a', 'nope'] },`, 'actions.d do: references unknown action "nope"'],
    ["a nested do", `a: { set: 'panel', to: 'closed' }, b: { set: 'focus', to: 'on' }, ab: { do: ['a', 'b'] }, d: { do: ['ab', 'a'] },`, '"ab" is itself a do action'],
    ["a member listed twice", `a: { set: 'panel', to: 'closed' }, b: { set: 'focus', to: 'on' }, d: { do: ['a', 'b', 'a'] },`, '"a" is listed twice'],
    ["a template-bound follower", `a: { set: 'panel', to: 'closed' }, t: { set: 'theme', from: 'themes' }, d: { do: ['a', 't'] },`, '"t" takes its value from the template'],
    ["a follower that asks for a save layer", `a: { set: 'panel', to: 'closed' }, keep: { save: true, layer: 'ask' }, d: { do: ['a', 'keep'] },`, '"keep" takes its value from the template'],
    ["a sibling key", `a: { set: 'panel', to: 'closed' }, b: { set: 'focus', to: 'on' }, d: { do: ['a', 'b'], to: 'x' },`, 'Unknown key "to" on a do action'],
  ])("%s", (_label, actions, message) => {
    expect(loadError(actions)).toContain(message);
  });

  test("a do that fires edit.toggle is demand enough for edit mode", () => {
    // No template names edit.toggle, so only the `do` can mint it.
    expect(() =>
      parseAndValidate(
        "<user>",
        config(
          `closePanel: { set: 'panel', to: 'closed' },
           editAndClose: { do: ['edit.toggle', 'closePanel'] },`,
          '{{ action "editAndClose" "✎" }}',
        ),
        ALLOWED,
        DEFAULT_DSL_CONFIG,
      ),
    ).not.toThrow();
  });
});
