import { RENDERERS, RENDERER_NAMES } from "../../src/config/lanes";
// [LAW:verifiable-goals] Byte-exact coverage of EVERY `{{ menu }}` the bundled
// default can render — both disclosure states — so that a change to where a
// menu's trigger glyph comes from is measured, not asserted.
//
// candybar-settings-ui-aok.4 moves the ▸/▾ out of the `{{ menu }}` runtime and
// into the authored template, which is a change no existing test could have
// caught: `test/integration/__snapshots__/dsl-spine.test.ts.snap` holds ONE line, and the
// only glyph in it belongs to an `{{ action }}` disclosure. This file is
// written FIRST, against unchanged code, precisely so the committed bytes are
// evidence rather than a description of the change — a snapshot taken after a
// change agrees with whatever the change did.
//
// Coverage is DERIVED, not listed: `menuHostingSegments` reads the validated
// bundled config and asks the template engine which segments reference the
// helper, and the answer is itself snapshotted. A future bundled menu joins the
// coverage by existing [LAW:dataflow-not-control-flow]; it cannot be forgotten,
// because adding one fails the coverage snapshot until it is acknowledged.
//
// The bundled default hosts none today: every settings-menu control — preset,
// theme, style, endcaps, colour depth — opens a carousel
// (test/integration/theme-carousel.test.ts), and the coverage snapshot below says so. The
// menus left to pin are edit mode's `+` insert affordances.

import { ansiOf, textOf } from "../../src/render/frame";
import type { Frame } from "../../src/render/frame";
import { linksOf, type DrawnLink } from "../../src/click/read";
import { createEngine } from "@promptctl/go-template-js";

import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { ADD_GLYPH } from "../../src/config/edit-glyphs";
import { EDIT_MODE_KEY } from "../../src/config/loader/edit-mode";
import { EDIT_NS } from "../../src/config/reserved-names";
import {
  DISCLOSURE_GLYPH_CLOSED,
  DISCLOSURE_GLYPH_OPEN,
} from "../../src/config/disclosure";
import { effectsOf, menuTriggerOf } from "../helpers/click";
import { sharedMenuStateKey } from "../../src/config/menu-keys";
import { buildRig } from "../helpers/rig";
import type { DslConfig } from "../../src/config/dsl-types";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { arrange } from "../helpers/configure";

const SID = sessionIdOf("s1");

// Static effective values: this file only ever OPENS disclosures, never picks
// an option, so the daemon-resolved labels stay fixed for the whole run and the
// committed bytes carry no environment in them.
const PAYLOAD = {
  hook_event_name: "Status",
  session_id: SID,
  cwd: "/tmp/proj",
  model: { id: "claude-opus-4-7", display_name: "Opus" },
  workspace: {
    current_dir: "/tmp/proj",
    project_dir: "/tmp/proj",
    added_dirs: [],
  },
  theme: { effective: "textual-dark" },
  style: { effective: "none" },
  endcaps: { effective: "powerline" },
  variation: { effective: "accent" },
  preset: { effective: "default" },
  colorCompatibility: { effective: "truecolor" },
  autoWrap: { effective: true },
  padding: { effective: 1 },
  renderer: { effective: "native" },
};

// [LAW:dataflow-not-control-flow] A menu's trigger identifies itself in its own
// click: it steps the menu's `[closed, member]` cycle and resets the menu's page
// cursor, so a ←/→ page click (a turn of the page alone) never reads as a
// trigger. So this test needs to know no key names — the member the cycle opens
// to IS the menu's apply-action name, which is also how each snapshot below gets
// its label.
interface Opener extends DrawnLink {
  readonly key: string;
  readonly member: string;
}
function menuOpeners(config: DslConfig, rendered: Frame): Opener[] {
  return linksOf(rendered).flatMap(({ url, text }) => {
    const trigger = menuTriggerOf(config, effectsOf(url));
    return trigger === undefined ? [] : [{ url, text, ...trigger }];
  });
}

function menuBar(root: string) {
  // No theme handed in: drawDsl resolves it from `globals.palette`, so these
  // bytes are the bundled default's own declared theme (tokyo-night) — the ones
  // the daemon really emits for this config. Before brandon-themes-dzl this rig
  // passed a textual-dark palette beside a config declaring tokyo-night, and the
  // snapshot pinned a bar production never renders.
  const rig = buildRig({
    source: `{ globals: {}, root: ${root} }`,
    label: "<user>",
    base: DEFAULT_DSL_CONFIG,
    sessionId: SID,
  });
  const render = (): Frame => rig.draw({ payload: PAYLOAD }).frame;
  const { config, sessionState, click } = rig;
  // Click by the label a user clicks. Loud when absent: a silently skipped
  // click would snapshot a closed menu under an "open" name and prove the
  // opposite of what this file claims [LAW:no-silent-failure].
  const clickLabel = async (rendered: Frame, label: string): Promise<void> => {
    const link = linksOf(rendered).find((l) => l.text.includes(label));
    if (!link) throw new Error(`no clickable region labelled "${label}"`);
    await click(link.url);
  };
  return { config, sessionState, render, click, clickLabel, ctx: rig.ctx };
}

// [LAW:single-enforcer] "Hosts a menu" is decided by the same authority the
// loader's synthesis pass uses — the parsed template's referenced functions —
// not by a substring scan that a pipeline or a `.menu` field name could fool.
function hostsMenu(template: string): boolean {
  const engine = createEngine<string>({ fromString: (s) => s });
  try {
    return engine.parse(template).referencedFunctions().has("menu");
  } catch {
    return false;
  }
}
// [LAW:one-type-per-behavior] Edit chrome's `+` affordances are excluded from
// the enumerated coverage because they are not N menus to cover — they are ONE
// synthesis site (`insertTerm`) minting an instance per insertion point, so
// their count is a fact about the active preset's segment count rather than
// about the menu surface. One rendered instance is the representative, and it
// gets its own bytes below.
function menuHostingSegments(config: DslConfig): string[] {
  return Object.entries(config.segments)
    .filter(
      ([name, seg]) => !name.startsWith(EDIT_NS) && hostsMenu(seg.template),
    )
    .map(([name]) => name)
    .sort();
}

describe("every {{ menu }} the bundled default renders", () => {
  // The coverage guard. A bundled menu added later lands in this list, and the
  // failing snapshot is the reminder that it wants bytes committed below.
  test("coverage: the menu-hosting segments of the bundled default", () => {
    const { config } = menuBar(`{ h: ['model'] }`);
    expect(menuHostingSegments(config)).toMatchSnapshot();
  });

  // The settings menu, reached the way a user reaches it. Its controls open
  // carousels rather than `{{ menu }}` grids (brandon-theme-picker-bgw.ef6,
  // .x2m), so it hosts no menu of its own; test/integration/theme-carousel.test.ts pins
  // what each carousel does.
  const openConfigMenu = async () => {
    const rig = menuBar(`{ h: ['directory', 'model'] }`);
    await rig.clickLabel(rig.render(), "🍫");
    await rig.clickLabel(rig.render(), "config");
    return rig;
  };

  test("the config menu with every picker closed: exact bytes", async () => {
    const rig = await openConfigMenu();
    const out = rig.render();
    // The pickers' labels are the one accordion of triggers here, and each
    // opens a carousel; no `{{ menu }}` grid is hosted beside them.
    expect(
      menuOpeners(rig.config, out).filter(
        (o) => o.key !== sharedMenuStateKey("candybar.pickers"),
      ),
    ).toEqual([]);
    expect(ansiOf(out)).toMatchSnapshot("closed");
  });

  // 🎨 look's 📺 renderer opens onto its four choices, each named and
  // explained; picking one is a session draft like every control in the menu.
  // Outside tmux and with no attach launcher, only the native statusline takes
  // a click, and the others say what they need. So the renderer's ◀ ▶ are
  // drawn with nowhere to go and take no click, and window placement says it
  // needs the WebKit window.
  test("the look menu with 📺 renderer open: exact bytes", async () => {
    const rig = menuBar(`{ h: ['directory', 'model'] }`);
    await rig.clickLabel(rig.render(), "🍫");
    await rig.clickLabel(rig.render(), "🎨 look");
    await rig.clickLabel(rig.render(), "📺 renderer");
    const out = rig.render();
    for (const name of RENDERER_NAMES)
      expect(textOf(out)).toContain(RENDERERS[name].label);
    expect(ansiOf(out)).toMatchSnapshot("renderer list open");
  });

  // [LAW:verifiable-goals] The affordance the ticket is about. These bytes
  // began as the "before" — every `+` rendered `+▸`, a `+` the template wrote
  // beside an arrow the `{{ menu }}` runtime appended — and they are the only
  // ones in this file the change was allowed to move.
  describe("edit mode's + insert affordances", () => {
    const editRig = () => {
      const rig = menuBar(`{ h: ['directory', 'model'] }`);
      arrange(rig.ctx, SID);
      return rig;
    };

    // The bar's first row: the one the door leads, below edit mode's own.
    const barRow = (out: Frame): string =>
      textOf(out)
        .split("\n")
        .find((line) => line.includes(ADD_GLYPH))!;

    test("closed: exact bytes of the whole edit-mode bar", () => {
      const rig = editRig();
      const out = rig.render();
      // Two segments ⇒ three insertion points, each a closed disclosure. The
      // requirement, verbatim: "I'd also prefer the 'plus sign' menus to NOT
      // have the arrow" — so no disclosure glyph rides beside a `+`, in either
      // state, while the settings menu's own `{{ action }}` disclosure keeps
      // the ▸ it has always authored.
      const row = barRow(out);
      expect(row).toContain(ADD_GLYPH);
      expect(row).not.toContain(`${ADD_GLYPH}${DISCLOSURE_GLYPH_CLOSED}`);
      expect(row).not.toContain(`${ADD_GLYPH}${DISCLOSURE_GLYPH_OPEN}`);
      expect(ansiOf(out)).toMatchSnapshot("closed");
    });

    test("one + opened: exact bytes", async () => {
      const rig = editRig();
      const opener = menuOpeners(rig.config, rig.render()).find((o) =>
        o.member.startsWith(EDIT_NS),
      );
      if (!opener) throw new Error("edit mode rendered no + opener");
      await rig.click(opener.url);
      const out = rig.render();
      expect(barRow(out)).not.toContain(`${ADD_GLYPH}${DISCLOSURE_GLYPH_OPEN}`);
      expect(ansiOf(out)).toMatchSnapshot("open");
    });

    // [LAW:verifiable-goals] The regression removing the glyph invites, pinned
    // so it cannot return quietly. A preset's N insertion points render
    // byte-identical rows and drop byte-identical bodies, so if the open one
    // does not LOOK different on row 0, the bar has stopped answering "which
    // `+` did I open" — and it answers only because the trigger binds a display
    // per state. A static display would pass every snapshot above and fail
    // here, which is the point.
    test("an opened + is distinguishable from its unopened siblings", async () => {
      const rig = editRig();
      const openers = menuOpeners(rig.config, rig.render()).filter((o) =>
        o.member.startsWith(EDIT_NS),
      );
      expect(openers.length).toBeGreaterThan(1);

      const closedRow = barRow(rig.render());
      await rig.click(openers[0]!.url);
      const openRow = barRow(rig.render());
      expect(openRow).not.toBe(closedRow);
    });
  });
});
