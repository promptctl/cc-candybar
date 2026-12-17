import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startBar, type BarSession } from "../../scripts/lib/drive-bar";
import { reportingClock } from "../../src/daemon/task-throws";
import { plainOf, textOf, type Frame } from "../../src/render/frame";
import { heldClock } from "../helpers/held-clock";
import { inWorkerBarDaemon, startDaemon } from "../helpers/in-worker-daemon";
import { WORKER_SHELL } from "../helpers/session-environment";

const ends = { leftEndcap: "prism", rightEndcap: "flame" };
const settings = [
  { key: "style", value: "inverted" },
  ...Object.entries(ends).map(([setting, value]) => ({
    preset: "default",
    placement: "edge",
    segment: "edge",
    setting,
    value,
  })),
];

const config = {
  globals: {
    palette: "nord",
    style: "none",
    endcaps: "capsule",
    nativeTransitions: true,
  },
  styles: { inverted: { lightnessScale: -1, lightnessShift: 1 } },
  variables: {
    shownStyle: { kind: "input", path: "style.shown" },
    copiedShownStyle: { kind: "template", template: "{{ .shownStyle }}" },
  },
  actions: {
    spin: { settings, animate: "reel" },
    apply: { settings },
    pick: { set: "style", from: "styles" },
  },
  segments: {
    edge: {
      bg: "surface",
      fg: "foreground",
      template: "EDGE[{{ .settings.leftEndcap }}/{{ .settings.rightEndcap }}]",
    },
    status: {
      template: "Chosen={{ .style.effective }} Shown={{ .copiedShownStyle }}.",
    },
    controls: {
      template:
        '{{ action "spin" "SPIN" }} {{ action "apply" "APPLY" }} {{ range styles }}{{ action "pick" . }} {{ end }}',
    },
  },
  root: { v: ["edge", "status", "controls"] },
};

function edge(frame: Frame) {
  const row = frame.rows.find(({ runs }) => plainOf(runs).includes("EDGE["));
  if (!row) throw new Error("Missing edge in " + textOf(frame));
  const match = /^(.*)EDGE\[([^\]]+)\](.*)$/.exec(plainOf(row.runs))!;
  const run = row.runs.find((r) => r.text.includes("EDGE"))!;
  return { left: match[1], choice: match[2], right: match[3], bg: run.bg };
}

async function click(bar: BarSession, label: string) {
  const clicked = await bar.click(label);
  expect(clicked.refused).toBeNull();
  return clicked.rendered;
}

test("each poll paints the shown style and both moving ends while cached templates read the editable choices", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-reel-paint-"));
  const source = path.join(dir, "config.json5");
  const clock = heldClock(new Date("2026-01-01T00:00:00Z"), reportingClock);
  try {
    fs.writeFileSync(source, JSON.stringify(config));
    const bar = await startBar(
      {
        config: source,
        cwd: dir,
        width: 250,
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
      const before = edge(await bar.render());
      const reference = bar.session("direct");
      await reference.render();
      const landed = edge(await click(reference, "APPLY"));
      expect(landed.choice).toBe("prism/flame");
      expect(landed.bg).toBeDefined();
      expect(landed.bg).not.toBe(before.bg);
      const start = edge(await click(bar, "SPIN"));
      expect(start).toEqual({ ...before, choice: landed.choice });

      const frames = [];
      for (let poll = 0; poll < 8; poll++) {
        await clock.settle(1000);
        const frame = await bar.render();
        const drawn = edge(frame);
        frames.push(drawn);
        expect(drawn.choice).toBe(landed.choice);
        const style = /Chosen=inverted Shown=([\w-]+)\./.exec(
          textOf(frame),
        )?.[1];
        if (!style) throw new Error("Missing style in " + textOf(frame));
        expect(drawn.bg).toBe(edge(await click(reference, style)).bg);
      }
      expect(frames.at(-1)).toEqual(landed);
      for (const field of ["left", "right", "bg"] as const) {
        expect(
          frames.some(
            (f) => f[field] !== before[field] && f[field] !== landed[field],
          ),
        ).toBe(true);
      }
    } finally {
      await bar.stop();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
