import { three } from "@promptctl/motion";
import {
  motionPanel,
  type Content,
} from "../../src/window-app/motion-panel.js";
import { partKey } from "../../src/render/part.js";
import type { PanelFrame } from "../../src/bar-window/panel-protocol.js";
import { land, until } from "./runner";

async function check() {
  const child = globalThis.document.createElement("iframe");
  child.style.cssText = "width:240px;height:20px;border:0";
  globalThis.document.body.append(child);
  const win = child.contentWindow!;
  const doc = win.document;
  doc.body.style.margin = "0";
  const bar = doc.createElement("main");
  bar.style.cssText =
    "position:relative;width:100%;height:20px;font:14px/20px monospace";
  doc.body.append(bar);
  const device = await three((e) => {
    throw e.error;
  });
  const outcomes: string[] = [];
  const panel = motionPanel(bar, device, (_, reason) => outcomes.push(reason));
  let time = 0;
  win.performance.now = () => time;
  const view: Content = {
    transitions: true,
    switchAnimation: "letters",
    async activate() {
      return "trip";
    },
    rows: [
      {
        runs: [
          {
            text: "Flight 34",
            fg: "#f77c23",
            attrs: [],
            clickable: true,
            [partKey]: {
              kind: "body",
              key: "trip",
              motion: {
                transitions: true,
                light: { kind: "fill", fraction: 0.6 },
              },
            },
          },
        ],
      },
    ],
  };
  const frame = (revision: number): PanelFrame => ({
    kind: "frame",
    revision,
    rows: [
      {
        runs: [
          {
            text: "Gate " + revision,
            bg: "#124879",
            attrs: [],
            clickable: true,
            body: "trip",
          },
        ],
      },
    ],
  });
  async function show(ready = true, frozen = false, content = view) {
    panel.present({
      view: content,
      cell: { width: 8, height: 20 },
      selection: "test",
      revision: 1,
      ready,
      frozen,
    });
    await panel.settled();
  }
  await show();
  const canvas = bar.querySelector("canvas")!;
  const pixels = () => canvas.toDataURL();
  const initial = pixels();
  panel.handoff({ direction: "hold", seed: 44 });
  await show(true, true);
  if (pixels() !== initial) throw Error("The hold lost the departing meter");
  async function tick(ms: number) {
    const previous = panel.presentation.get();
    time += ms;
    await until(
      "Motion presents the next switch frame",
      () => panel.presentation.get() !== previous,
    );
    await panel.settled();
    return pixels();
  }
  async function fly(wait: number) {
    panel.handoff({ direction: "juiced", seed: 44, frame: frame(1) });
    await show(false, true);
    time += wait;
    await show(true, true);
    if (panel.hit(19, 10)) throw Error("Early terminal input");
    const samples = [await tick(100), await tick(160), await tick(210)];
    if (new Set(samples).size < 2) throw Error("No airborne material");
    await tick(850);
    if (panel.hit(18, 10)?.terminal !== 1 || panel.hit(14, 10))
      throw Error("Incorrect terminal inset");
    panel.handoff({ direction: "juiced", seed: 44, frame: frame(2) });
    await show(true, true);
    if (panel.hit(18, 10)?.terminal !== 2)
      throw Error("Reading restarted playback");
    return samples;
  }
  const fast = await fly(0);
  panel.handoff({ direction: "cancel", seed: 44 });
  await show();
  const slow = await fly(8300);
  if (fast.some((sample, i) => sample !== slow[i]))
    throw Error("Launch delay changed the drawing");
  await tick(7000);
  const final = pixels();
  panel.handoff({ direction: "juiced", seed: 44, frame: frame(3) });
  await show(true, true);
  if (final !== pixels()) throw Error("Replayed the final frame");
  panel.handoff({ direction: "web", seed: 52, frame: frame(2) });
  await show(false);
  if (pixels() !== final) throw Error("Cold panel flashed the destination");
  await show();
  if (panel.hit(18, 10)) throw Error("Early web input");
  await tick(1450);
  if (!panel.hit(18, 10)?.activate) throw Error("Landed web control disabled");
  child.style.width = "210px";
  await show();
  panel.handoff({ direction: "web", seed: 53, frame: frame(2) });
  await show(true, false, { ...view, transitions: false });
  panel.handoff({ direction: "juiced", seed: 54, frame: frame(4) });
  await show(true, true, { ...view, switchAnimation: "off" });
  panel.handoff({ direction: "juiced", seed: 55, frame: frame(1) });
  await show(true, true, { ...view, switchAnimation: "shatter" });
  await tick(100);
  await tick(160);
  if ((await tick(210)) === fast[2]) throw Error("Shatter reused lettering");
  await tick(7000);
  panel.dispose();
  device.dispose();
  return JSON.stringify(outcomes);
}
land(check());
