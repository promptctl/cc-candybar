import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { installedHandoff } from "../../src/window-app/handoff";
import { FrameRows } from "../../src/window-app/rows";
import { MotionLayer } from "../../src/window-app/motion";
import { partKey } from "../../src/render/part";
import type { PanelFrame } from "../../src/bar-window/panel-protocol";

// Exercise the same child-document boundary as the installed WebKit page.
// Advance only the child's clock. A slow launch can change no flight time.
export function installed() {
  const child = document.createElement("iframe");
  // The panel's viewport is the rows Claude printed, which the switch plays
  // in. Here the bar fills it, and is as wide as it, as in the panel.
  child.style.cssText = "width:240px;height:20px;border:0";
  document.body.append(child);
  const win = child.contentWindow!;
  const doc = win.document;
  doc.body.style.margin = "0";
  const bar = doc.createElement("main");
  // Positioned, so the motion layer's overlay lays over this bar, as in the panel.
  bar.style.cssText = "position:relative;width:100%;height:20px;font:14px/20px monospace";
  doc.body.append(bar);
  const root = createRoot(bar);
  const rows = [
    {
      runs: [
        {
          text: "Flight 34",
          fg: "#f77c23",
          attrs: [],
          clickable: true,
          [partKey]: { kind: "body" as const, key: "trip",
            motion: {transitions: true, light: {kind:"fill" as const, fraction:0.6}} },
        },
      ],
    },
  ];
  const render = (phase: "live" | "frozen") => flushSync(() => root.render(<>
    <FrameRows rows={rows} />
    <MotionLayer surface="panel" phase={phase} runs={rows[0]!.runs} />
  </>));
  render("live");
  const meter = bar.querySelector("canvas")!;
  const pixels = meter.toDataURL();
  if (!meter.getContext("2d")!.getImageData(0, 0, meter.width, meter.height).data.some(x => x))
    throw Error("Expected a painted meter before departure");
  render("frozen");
  if (bar.querySelector("canvas")?.toDataURL() !== pixels)
    throw Error("The hold lost the departing meter");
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
  const view = {
    ready: false,
    switchAnimation: "letters" as import("../../src/config/animation-settings").SwitchAnimation,
    transitions: true,
    metrics: { width: 8, height: 20 },
    current: { rows, nextChangeMs: Infinity },
  };
  let time = 0,
    next: FrameRequestCallback | undefined;
  win.performance.now = () => time;
  win.requestAnimationFrame = (f) => {
    next = f;
    return 1;
  };
  win.cancelAnimationFrame = () => {
    next = undefined;
  };
  const tick = (ms: number) => {
    if (!next) throw Error("Expected motion to have another frame");
    time += ms;
    const draw = next;
    next = undefined;
    draw(time);
  };
  const outcomes: string[] = [];
  const player = installedHandoff(
    bar,
    () => view,
    (_seed, reason) => outcomes.push(reason),
  );
  const stage = () => doc.querySelector<HTMLElement>(".handoff");
  // The copies of the departing bar carry their own, still meter canvas.
  const flight = () => stage()?.querySelector<HTMLCanvasElement>("canvas:not(main canvas)")?.toDataURL();
  function play(wait: number) {
    player.update({ direction: "hold", seed: 44 });
    player.update({ direction: "juiced", seed: 44, frame: frame(1) });
    if (next || stage() || player.webControl("trip"))
      throw Error("Playing during resume");
    time += wait;
    view.ready = true;
    player.present();
    if (!stage() || player.terminalControl(19, 10))
      throw Error("Missing source or early input");
    if (stage()!.querySelector<HTMLCanvasElement>("main canvas")?.toDataURL() !== pixels)
      throw Error("The departing drawing lost its meter");
    const samples = [100, 160, 210].map((ms) => {
      tick(ms);
      return flight();
    });
    if (new Set(samples).size < 2)
      throw Error("No airborne material in the panel");
    tick(850);
    const hit = player.terminalControl(18, 10);
    if (
      hit?.revision !== 1 ||
      hit.at.run !== 0 ||
      player.terminalControl(14, 10)
    )
      throw Error("Juiced hit area did not settle at Claude's inset");
    player.update({ direction: "juiced", seed: 44, frame: frame(2) });
    if (player.terminalControl(18, 10)?.revision !== 2)
      throw Error("Reading restarted playback");
    return samples;
  }
  const fast = play(0);
  player.update({ direction: "cancel", seed: 44 });
  view.ready = false;
  const slow = play(8300);
  if (fast.some((value, i) => value !== slow[i]))
    throw Error("Launch delay changed the particles");
  tick(7000);
  player.update({ direction: "juiced", seed: 44, frame: frame(3) });
  if (
    next ||
    outcomes.join() !== "complete" ||
    !stage()?.textContent?.includes("Gate 2")
  )
    throw Error("A queued update replaced the final drawing or replayed it");
  view.ready = false;
  // A newly attached page can report an empty view before it receives
  // the session and the user's motion preference.
  view.current.rows = [];
  view.transitions = false;
  player.update({ direction: "web", seed: 52, frame: frame(2) });
  if (outcomes.join() !== "complete" || next || stage())
    throw Error("An empty view settled the switch before the session arrived");
  view.current.rows = rows;
  view.transitions = true;
  player.present();
  if (next || !stage()?.textContent?.includes("Gate 2"))
    throw Error("Cold panel flashed the destination");
  view.ready = true;
  player.present();
  if (player.webControl("trip")) throw Error("Early graphical control");
  tick(1450);
  if (!player.webControl("trip")) throw Error("Landed button still disabled");
  child.style.width = "210px";
  player.present();
  if (next || stage() || outcomes.at(-1) !== "resized")
    throw Error("Abandoned resize drawing");
  view.transitions = false;
  player.update({ direction: "web", seed: 53, frame: frame(2) });
  if (next || stage() || outcomes.at(-1) !== "motion disabled")
    throw Error("Animated disabled switch");
  child.style.width = "240px";
  view.transitions = true;
  view.switchAnimation = "off";
  player.update({direction:"juiced", seed:54, frame:frame(4)});
  if(next || stage() || outcomes.at(-1)!=="motion disabled") throw Error("Switch preference was ignored");
  view.switchAnimation = "shatter";
  player.update({direction:"juiced", seed:44, frame:frame(1)});
  tick(100);
  tick(160);
  tick(210);
  const other = flight();
  if(!other || other === fast[2]) throw Error("Shatter reused the lettering flight");
  tick(7000);
  if (next || outcomes.at(-1)!=="complete") throw Error("Shatter never finished");
  player.close();
  root.unmount();
  child.remove();
}
