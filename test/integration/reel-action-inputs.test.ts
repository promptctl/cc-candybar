import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import JSON5 from "json5";
import { linksOf, startBar, type Bar } from "../../scripts/lib/drive-bar";
import { BAR_SESSION_ID } from "../../scripts/lib/hook-data";
import { reportingClock } from "../../src/daemon/task-throws";
import { textOf } from "../../src/render/frame";
import { heldClock, type HeldClock } from "../helpers/held-clock";
import { inWorkerBarDaemon, startDaemon } from "../helpers/in-worker-daemon";
import { WORKER_SHELL } from "../helpers/session-environment";

async function exercise(run: (bar: Bar, clock: HeldClock) => Promise<void>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-reel-inputs-"));
  const config = path.join(dir, "config.json5");
  const clock = heldClock(new Date("2026-01-01T00:00:00Z"), reportingClock);
  try {
    fs.writeFileSync(
      config,
      JSON.stringify({
        globals: { nativeTransitions: true, shade: "deepest", palette: "nord" },
        variables: {
          depth: { kind: "input", path: "history.undo", type: "number" },
          actualShade: { kind: "input", path: "shade.effective" },
          visibleShade: { kind: "input", path: "shade.shown" },
          copiedShade: { kind: "template", template: "{{ .actualShade }}" },
          page: { kind: "state", key: "page", default: "0" },
          stamp: { kind: "state", key: "stamp" },
        },
        actions: {
          durableSpin: {
            persist: "shade",
            to: "muted",
            layer: "user",
            animate: "reel",
          },
          prep: { set: "shade", to: "middle" },
          spin: {
            settings: [{ key: "shade", value: "muted" }],
            animate: "reel",
          },
          pin: { persist: "shade", from: "shades", layer: "user" },
          theme: { set: "theme", from: "themes", animate: "reel" },
          stamp: { set: "stamp", to: "yes" },
          compound: { do: ["theme", "stamp"] },
          page: { set: "page", int: true },
        },
        segments: {
          shade: {
            template:
              "Shade={{ .visibleShade }} Effective={{ .copiedShade }} Undo={{ .depth }}",
          },
          controls: {
            template:
              '{{ action "durableSpin" "DURABLE" }} {{ action "prep" "PREP" }} {{ action "spin" "SPIN" }} {{ action "pin" "PIN" .shade.effective }} {{ action "pin" "ALIAS" (printf "%s" .copiedShade) }} {{ action "pin" "DIRECT" "middle" }} {{ action "pin" "SHOWN" .shade.shown }}',
          },
          ring: { template: '{{ swatches "compound" "page" }}' },
          paletteName: {
            template: "Palette={{ .theme.shown }} Stamp={{ .stamp }}",
          },
        },
        root: { h: ["shade", "controls", "ring", "paletteName"] },
      }),
    );
    const bar = await startBar(
      {
        config,
        cwd: dir,
        width: 200,
        rows: 60,
        ssh: false,
        shell: WORKER_SHELL,
      },
      async ({ env }) => {
        const daemon = startDaemon({ ...process.env, ...env }, { clock });
        return inWorkerBarDaemon(daemon);
      },
    );
    try {
      await bar.render();
      await run(bar, clock);
    } finally {
      await bar.stop();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test.each([
  ["PIN", "muted"],
  ["ALIAS", "muted"],
  ["DIRECT", "middle"],
  ["SHOWN", "middle"],
])(
  "the signed %s pick writes %s while the reel shows middle",
  async (label, expected) => {
    await exercise(async (bar) => {
      expect((await bar.click("PREP")).refused).toBeNull();
      const spin = await bar.click("SPIN");
      expect(spin.refused).toBeNull();
      expect(textOf(spin.rendered)).toContain("Shade=middle Effective=muted");
      expect(bar.stored()[BAR_SESSION_ID]?.shade).toBe("muted");
      const globals = () =>
        JSON5.parse(fs.readFileSync(bar.configPath, "utf8")).globals;
      expect(globals().shade).toBe("deepest");
      const pin = await bar.click(label);
      expect(pin.refused).toBeNull();
      expect(globals().shade).toBe(expected);
    });
  },
);

test.each(["◀", "▶"])(
  "the %s swatch arrow reels a marked compound head and applies its follower",
  async (glyph) => {
    await exercise(async (bar, clock) => {
      const row = (await bar.render()).rows.find((r) =>
        linksOf({ rows: [r] }).some((l) => l.text === "?"),
      );
      const arrow =
        row && linksOf({ rows: [row] }).find((l) => l.text === glyph);
      if (!arrow) throw new Error("Missing swatch arrow " + glyph);
      const click = await bar.follow(arrow.url);
      expect(click.refused).toBeNull();
      const picks = bar.stored()[BAR_SESSION_ID]!;
      expect(textOf(click.rendered)).toContain("Stamp=yes");
      expect(picks.theme).not.toBe("nord");
      expect(textOf(click.rendered)).toContain("Palette=nord");
      await clock.settle(8500);
      expect(textOf(await bar.render())).toContain("Palette=" + picks.theme);
    });
  },
);

test("choosing the durable reel destination again settles without another undo step", async () => {
  await exercise(async (bar) => {
    const spin = await bar.click("DURABLE");
    expect(spin.refused).toBeNull();
    expect(textOf(spin.rendered)).toContain(
      "Shade=deepest Effective=muted Undo=1",
    );
    const same = await bar.click("PIN");
    expect(same.refused).toBeNull();
    expect(textOf(same.rendered)).toContain(
      "Shade=muted Effective=muted Undo=1",
    );
    expect(
      JSON5.parse(fs.readFileSync(bar.configPath, "utf8")).globals.shade,
    ).toBe("muted");
  });
});
