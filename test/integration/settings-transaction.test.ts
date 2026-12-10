import { prepareIsolatedDaemonEnv } from "../helpers/spawn-isolated-daemon";
import {
  click,
  frameRequest,
  renderBody,
  refusedClick,
} from "../helpers/daemon-e2e";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { linksOf, startBar } from "../../scripts/lib/drive-bar";
import { textOf } from "../../src/render/frame";
import { DOOR_GLYPH } from "../../src/config/disclosure";
import { placementDraftKey } from "../../src/config/placement-identity";
import { inProcessRenderer } from "../../src/in-process-renderer";
import type { SettingsPresentation } from "../../src/renderer/verbs";
import { reportingClock } from "../../src/daemon/task-throws";
import { heldClock } from "../helpers/held-clock";
import { startDaemon } from "../helpers/in-worker-daemon";
import { WORKER_SHELL } from "../helpers/session-environment";

jest.setTimeout(60_000);

const end = (setting: string, value: string) => ({
  preset: "default",
  placement: "a",
  segment: "a",
  setting,
  value,
});
const batch = [
  { key: "shade", value: "middle" },
  end("leftEndcap", "prism"),
  end("rightEndcap", "flame"),
  { key: "shade", value: "muted" },
];
const actions = {
  look: { settings: batch },
  bad: {
    settings: [
      { key: "shade", value: "middle" },
      end("rightEndcap", "missing"),
    ],
  },
  refine: { settings: [end("leftEndcap", "capsule")] },
  undoLook: { undo: true },
  redoLook: { redo: true },
};
const source = JSON.stringify({
  globals: { shade: "middle" },
  actions,
  variables: {
    undoDepth: { kind: "input", path: "history.undo", type: "number" },
  },
  segments: {
    a: { template: "A={{ .settings.leftEndcap }}/{{ .settings.rightEndcap }}" },
    b: { template: "B={{ .settings.leftEndcap }}/{{ .settings.rightEndcap }}" },
    controls: {
      template:
        '{{ .shade.effective }} undo={{ .undoDepth }} {{ action "look" "LOOK" }} {{ action "bad" "BAD" }} {{ action "refine" "REFINE" }} {{ action "undoLook" "UNDO" }} {{ action "redoLook" "REDO" }}',
    },
  },
  root: { h: ["a", "b", "controls"] },
});

test("a signed look commits once, hands off, and remains editable through Arrange", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-look-"));
  const config = path.join(dir, "config.json5");
  fs.writeFileSync(config, source);
  let clock: ReturnType<typeof makeClock>;
  const makeClock = () => heldClock(new Date(), reportingClock);
  const transitions: SettingsPresentation[] = [];
  const bar = await startBar(
    { config, cwd: dir, width: 250, rows: 60, ssh: false, shell: WORKER_SHELL },
    async ({ env }) => {
      clock = makeClock();
      const daemon = startDaemon(
        { ...process.env, ...env },
        {
          clock,
          renderer: inProcessRenderer(
            (renderer) => ({
              ...renderer,
              answer(input) {
                if (input.kind === "event" && input.event.kind === "click")
                  clock.burn(200);
                return renderer.answer(input);
              },
            }),
            (_session, change) => transitions.push(change),
          ),
        },
      );
      return { target: daemon, stop: daemon.stop };
    },
  );
  try {
    const before = textOf(await bar.render());
    expect(before).toContain("middle undo=0");
    const receipt = clock!.monotonic() / 1000;
    const look = await bar.click("LOOK");
    expect(look.refused).toBeNull();
    expect(textOf(look.rendered)).toContain("A=prism/flame");
    expect(textOf(look.rendered)).toContain("B=bar/bar");
    expect(textOf(look.rendered)).toContain("muted undo=1");
    const id = { preset: "default", id: "a", segment: "a" };
    expect(transitions).toEqual([
      {
        received: receipt,
        changes: expect.arrayContaining([
          { key: "shade", before: "middle", after: "muted" },
          {
            key: placementDraftKey(id, "leftEndcap"),
            before: "bar",
            after: "prism",
          },
          {
            key: placementDraftKey(id, "rightEndcap"),
            before: "bar",
            after: "flame",
          },
        ]),
      },
    ]);
    expect(transitions[0]!.changes).toHaveLength(3);
    expect((await bar.click("LOOK")).refused).toBeNull();
    expect((await bar.click("BAD")).refused).toContain("rightEndcap");
    expect(transitions).toHaveLength(1);
    expect(textOf(await bar.render())).toContain("muted undo=1");
    await bar.restart();
    expect(textOf(await bar.render())).toContain("A=prism/flame");
    expect(textOf((await bar.click("UNDO")).rendered)).toContain("A=bar/bar");
    expect(textOf((await bar.click("REDO")).rendered)).toContain(
      "A=prism/flame",
    );
    for (const finish of ["↩ cancel", "✓ save"]) {
      const refine = linksOf(await bar.render()).find(
        (l) => l.text === "REFINE",
      )!;
      if (!linksOf(await bar.render()).some((l) => l.text === "✎ arrange"))
        await bar.click(DOOR_GLYPH);
      await bar.click("✎ arrange");
      expect((await bar.stale(refine)).refused).toBeNull();
      await bar.restart();
      expect(textOf(await bar.render())).toContain("✓ save");
      const done = await bar.click(finish);
      expect(done.refused).toBeNull();
      expect(textOf(done.rendered)).toContain(
        finish === "✓ save" ? "A=capsule/flame" : "A=prism/flame",
      );
    }
    await bar.restart();
    const saved = textOf(await bar.render());
    expect(saved).toContain("A=capsule/flame");
    expect(saved).toContain("B=bar/bar");
    expect(fs.readFileSync(bar.configPath, "utf8")).toMatch(
      /leftEndcap["']?\s*:\s*["']capsule/,
    );
  } finally {
    await bar.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a drawn layer write cannot follow the session to another config file", async () => {
  const { env } = prepareIsolatedDaemonEnv("ccb-layer-identity");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-layer-"));
  const write = {
    actions: {
      pad: { persist: "padding", min: 0, max: 4, by: 1, layer: "user" },
    },
    segments: { control: { template: '{{ action "pad" "PAD" }}' } },
    root: "control",
  };
  const first = path.join(dir, "first.json5"),
    second = path.join(dir, "second.json5");
  const bytes = JSON.stringify(write);
  for (const file of [first, second]) fs.writeFileSync(file, bytes);
  const daemon = startDaemon(env);
  try {
    const draw = (file: string) =>
      frameRequest(
        daemon,
        renderBody("same-session", dir, { termCols: 160 }, [
          "cc-candybar",
          "--config-only",
          file,
        ]),
      );
    const link = linksOf(await draw(first)).find((l) => l.text === "PAD")!;
    const current = linksOf(await draw(second)).find((l) => l.text === "PAD")!;
    expect(current.url).not.toBe(link.url);
    await refusedClick(daemon, link.url, "bad-request");
    expect(fs.readFileSync(first, "utf8")).toBe(bytes);
    expect(fs.readFileSync(second, "utf8")).toBe(bytes);
    await click(daemon, current.url);
    expect(fs.readFileSync(second, "utf8")).not.toBe(bytes);
  } finally {
    await daemon.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a test reel and a bar with motion disabled have the same settled settings, frame and cadence", async () => {
  async function run(animated: boolean) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-reel-"));
    const config = path.join(dir, "config.json5");
    fs.writeFileSync(config, source);
    const clock = heldClock(new Date(1800000000000), reportingClock);
    let latest: SettingsPresentation | undefined;
    let pushed = 0;
    const bar = await startBar(
      {
        config,
        cwd: dir,
        width: 250,
        rows: 60,
        ssh: false,
        shell: WORKER_SHELL,
      },
      async ({ env }) => {
        const daemon = startDaemon(
          { ...process.env, ...env },
          {
            clock,
            renderer: inProcessRenderer(
              (renderer) => ({
                async answer(input) {
                  if (input.event.kind === "click") clock.burn(200);
                  const result = await renderer.answer(input);
                  pushed += result.frames.length;
                  return result;
                },
              }),
              animated
                ? (_sid, change) => {
                    latest = change;
                  }
                : undefined,
            ),
          },
        );
        return { target: daemon, stop: daemon.stop };
      },
    );
    try {
      await bar.render();
      const receipt = clock.monotonic() / 1000;
      const clicked = await bar.click("LOOK");
      expect(clicked.refused).toBeNull();
      const shade = latest?.changes.find((c) => c.key === "shade");
      // A consumer samples the transition on its own presentation clock.
      const displayed = () =>
        latest && clock.monotonic() / 1000 < latest.received + 0.4
          ? shade?.before
          : shade?.after;
      if (animated) {
        expect(latest?.received).toBe(receipt);
        expect(displayed()).toBe("middle");
      }
      await clock.settle(250);
      if (animated) expect(displayed()).toBe("muted");
      const frame = await bar.render();
      const count = pushed;
      await clock.settle(500);
      expect(pushed).toBe(count);
      return {
        text: textOf(frame),
        rows: frame.rows.map((r) =>
          r.runs.map(({ text, fg, bg, attrs }) => ({ text, fg, bg, attrs })),
        ),
        picks: bar.stored(),
        motion: frame.motion,
      };
    } finally {
      await bar.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  expect(await run(true)).toEqual(await run(false));
});
