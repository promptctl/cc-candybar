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
import { placementSettingKey } from "../../src/config/placement-identity";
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
            key: placementSettingKey(id, "leftEndcap"),
            before: "bar",
            after: "prism",
          },
          {
            key: placementSettingKey(id, "rightEndcap"),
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

test.each([true, false])(
  "an authored settings reel honors transitions=%s and lands on an editable look",
  async (transitions) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-reel-"));
    const config = path.join(dir, "config.json5");
    const authored = JSON.parse(source);
    authored.globals.nativeTransitions = transitions;
    authored.globals.palette =
      '{{ if eq .drawing.by "request" }}nord{{ else }}dracula{{ end }}';
    authored.actions.look.animate = "reel";
    authored.actions.reselect = {
      settings: [{ key: "shade", value: "muted" }],
    };
    authored.segments.controls.template +=
      ' {{ action "reselect" "RESELECT" }}';
    authored.actions.look.settings.push({ key: "theme", value: "dracula" });
    authored.segments.controls.template =
      authored.segments.controls.template.replace(
        ".shade.effective",
        ".shade.shown",
      ) + " Theme={{ .theme.shown }}";
    authored.segments.a.template = authored.segments.a.template.replaceAll(
      ".settings.",
      ".shownSettings.",
    );
    fs.writeFileSync(config, JSON.stringify(authored));
    const clockAt = (ms: number) => heldClock(new Date(ms), reportingClock);
    let clock = clockAt(1800000000000);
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
        const daemon = startDaemon({ ...process.env, ...env }, { clock });
        return { target: daemon, stop: daemon.stop };
      },
    );
    try {
      const before = await bar.render();
      expect(textOf(before)).toContain("Theme=nord");
      const link = linksOf(before).find((l) => l.text === "LOOK")!;
      await clock.settle(9500);
      const clicked = await bar.stale(link);
      expect(clicked.refused).toBeNull();
      expect(textOf(clicked.rendered)).toContain(
        transitions ? "A=bar/bar" : "A=prism/flame",
      );
      expect(textOf(clicked.rendered)).toContain(
        transitions ? "middle undo=1" : "muted undo=1",
      );
      expect(textOf(clicked.rendered)).toContain(
        transitions ? "Theme=nord" : "Theme=dracula",
      );
      if (transitions) {
        expect(clicked.rendered.nextChange).toBeGreaterThan(clock.now() / 1000);
        expect(Number.isFinite(clicked.rendered.nextChange)).toBe(true);
      }
      // Both paths own the landing as soon as the click returns.
      expect(Object.values(bar.stored())[0]).toMatchObject({ shade: "muted" });
      const frames = new Set<string>();
      for (let i = 0; i < 9; ++i) {
        clock.burn(1000);
        const frame = await bar.render();
        const text = textOf(frame);
        expect(text).toContain("B=bar/bar");
        frames.add(text.match(/A=([^ ]+)/)![1]!);
        if (i === 1) {
          clock = clockAt(clock.now());
          await bar.restart();
          expect(textOf(await bar.render())).toBe(text);
        }
      }
      if (transitions) expect(frames.size).toBeGreaterThan(1);
      else expect(frames.size).toBe(1);
      const final = await bar.render();
      expect(textOf(final)).toContain("A=prism/flame");
      expect(textOf(final)).toContain("muted undo=1");
      expect(textOf(final)).toContain("Theme=dracula");
      expect(final.nextChange).toBe(Infinity);
      const refined = await bar.click("REFINE");
      expect(textOf(refined.rendered)).toContain("A=capsule/flame");
      expect(textOf((await bar.click("UNDO")).rendered)).toContain(
        "A=prism/flame",
      );
      expect(textOf((await bar.click("UNDO")).rendered)).toContain("A=bar/bar");
      expect(textOf((await bar.click("REDO")).rendered)).toContain(
        "A=prism/flame",
      );
      if (transitions) {
        await bar.click("UNDO");
        await bar.click("LOOK");
        const same = await bar.click("RESELECT");
        expect(same.refused).toBeNull();
        expect(textOf(same.rendered)).toContain("muted undo=1");
        expect(textOf(same.rendered)).toContain("A=bar/bar");
        const edit = await bar.click("REFINE");
        expect(textOf(edit.rendered)).toContain("A=capsule/bar");
        expect(textOf((await bar.click("UNDO")).rendered)).toContain(
          "A=prism/bar",
        );
        expect(textOf((await bar.click("REDO")).rendered)).toContain(
          "A=capsule/bar",
        );
        clock.burn(8500);
        expect(textOf(await bar.render())).toContain("A=capsule/flame");
      }
    } finally {
      await bar.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);
