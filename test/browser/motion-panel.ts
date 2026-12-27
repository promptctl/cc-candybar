import { three } from "@promptctl/motion";
import { motionPanel } from "../../src/window-app/motion-panel.js";
import { partKey } from "../../src/render/part.js";
import type { DisplayView } from "../../src/window-app/renderer-link.js";
import { land, nextFrame, until } from "./runner";

async function measure() {
  const child = globalThis.document.createElement("iframe");
  child.height = "32";
  globalThis.document.body.append(child);
  const doc = child.contentDocument!;
  const css = doc.createElement("link");
  css.rel = "stylesheet";
  css.href = new URL("panel.css", globalThis.location.href).href;
  await new Promise<void>((resolve, reject) => {
    css.onload = () => resolve();
    css.onerror = reject;
    doc.head.append(css);
  });
  await doc.fonts.load('16px "Candybar Powerline"', "");
  const root = doc.createElement("main");
  doc.body.append(root);
  const faults: string[] = [];
  const device = await three((event) =>
    faults.push(event.error?.message ?? event.kind),
  );
  const panel = motionPanel(root, device);
  const presses: unknown[] = [];
  const plain = { text: " ", attrs: [], clickable: false, bg: "#0044ff" };
  const label = {
    ...plain,
    text: "42",
    clickable: true,
    action: "reading",
    bg: "#ff0000",
    [partKey]: { kind: "body", key: "meter" } as const,
  };
  const join = {
    ...plain,
    text: "",
    fg: "#ff0000",
    [partKey]: { kind: "join", left: "meter" } as const,
  };
  const view: DisplayView = {
    rows: [{ runs: [label, join] }, { runs: [plain, label] }],
    sampledAt: 0,
    nextChangeMs: Infinity,
    transitions: false,
    canvas: { kind: "still" },
    release() {},
    commit() {},
    async activate(press) {
      presses.push(press);
      return "ok";
    },
  };
  const frame = {
    view,
    cell: { width: 12, height: 24 },
    revision: 7,
    selection: "session",
  };
  async function ready(id: number) {
    await until("Motion accepts the fitted rows", () => {
      const state = panel.presentation.get();
      if (state.state === "failed" || state.state === "stale")
        throw state.error;
      return (
        state.state === "current" &&
        state.frame.revision === id &&
        state.activity === "idle"
      );
    });
  }
  await ready(panel.present(frame));
  const canvas = root.querySelector("canvas")!;
  const pixels = canvas.getContext("2d")!;
  const rgb = (x: number, y: number) =>
    Array.from(pixels.getImageData(x, y, 1, 1).data).slice(0, 3);
  const before = rgb(2, 2);
  const seam = [rgb(25, 12), rgb(35, 1)];
  const inert = !panel.hit(29, 12) && !panel.hit(5, 28)?.activate;
  doc.body.scrollTop = 16;
  const hover = panel.hit(18, 20)?.body;
  const sample = [
    view.rows[0]!,
    {
      runs: [
        plain,
        { ...label, text: "4" },
        { ...label, text: "3", fg: "#ffffff", bg: "#00ff00" },
      ],
    },
  ];
  const second = panel.present({ ...frame, sample });
  await ready(second);
  const hit = panel.hit(30, 20);
  await hit?.activate?.({ button: 2, ctrl: true, shift: false, alt: true });
  const after = rgb(30, 47);
  const numeral = pixels
    .getImageData(24, 24, 12, 24)
    .data.some((value, index) => index % 4 === 0 && value > 128);
  const last = panel.present({
    ...frame,
    selection: "other",
    revision: 8,
    view: { ...view, rows: [{ runs: [plain] }] },
  });
  const stale = !!panel.hit(30, 20);
  await ready(last);
  await hit?.activate?.({ button: 0, ctrl: false, shift: false, alt: false });
  const settled = panel.presentation.get();
  await nextFrame();
  const idle = settled === panel.presentation.get();
  const reused =
    root.querySelector("canvas") === canvas &&
    root.querySelectorAll("canvas").length === 1;
  panel.dispose();
  device.dispose();
  return JSON.stringify({
    before,
    seam,
    inert,
    hover,
    action: hit?.action,
    presses,
    after,
    numeral,
    stale,
    idle,
    reused,
    disposed: !root.querySelector("canvas") && !panel.hit(5, 20),
    faults,
  });
}
land(measure());
