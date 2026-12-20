import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { partKey } from "../../src/render/part";
import { COMPONENTS, responseOf, type Component } from "../../src/render/response";
import { MotionLayer } from "../../src/window-app/motion";

// Drive only observed readings. There is no switch or departing picture.
export async function recovery() {
  const host = document.createElement("div");
  host.style.cssText = "position:relative;display:flex;width:400px;line-height:22px";
  document.body.append(host);
  const root = createRoot(host);
  let used = 0;
  function show(value: string, effects: readonly Component[]) {
    const runs = [{
      text: value, attrs: [], clickable: false,
      [partKey]: { kind: "body" as const, key: "check",
        motion: { transitions: true, signal: { name: "health", value, on: {from:"503",to:"200",effects} } } },
    }];
    flushSync(() => root.render(<>
      <span data-motion="check">{value}</span>
      <button type="button" onClick={() => used++}><span data-motion="next">Logs</span></button>
      <MotionLayer surface="page" runs={runs} />
    </>));
  }
  // [LAW:no-ambient-temporal-coupling] A response's durations are product
  // time (the recoil lasts 100 ms), so the phase holds the page's clock and
  // turns it. A landing is stamped, and every frame the layer asks for is
  // drawn, at the instant the phase chose, on any machine.
  const real = { now: performance.now, request: window.requestAnimationFrame, cancel: window.cancelAnimationFrame };
  const frames = new Map<number, FrameRequestCallback>();
  let requests = 0;
  let time = performance.now();
  performance.now = () => time;
  window.requestAnimationFrame = (frame) => {
    frames.set(++requests, frame);
    return requests;
  };
  window.cancelAnimationFrame = (request) => void frames.delete(request);
  // Moves the clock, then draws the frames asked for before the move.
  function turn(ms: number) {
    time += ms;
    const due = [...frames.values()];
    frames.clear();
    for (const frame of due) frame(time);
  }
  try {
    const responses: readonly (readonly Component[])[] = [COMPONENTS, ["flash"], ["recoil"]];
    for (const response of responses) {
      show("503", response);
      const button = host.querySelector("button")!;
      const canvas = host.querySelector("canvas")!;
      const status = host.querySelector<HTMLElement>("[data-motion=check]")!;
      const top = status.getBoundingClientRect().top;
      const baseline = button.getBoundingClientRect().top;
      const lit = () => canvas.getContext("2d")!.getImageData(0,0,canvas.width,canvas.height)
        .data.some((v,i) => i % 4 === 3 && v > 0);
      const displaced = () => status.getBoundingClientRect().top > top;
      const flash = response.includes("flash");
      const recoil = response.includes("recoil");
      // 48 ms into a landing, the recoil is near its peak and the flash is
      // still bright.
      show("200", response);
      turn(48);
      if (lit() !== flash || displaced() !== recoil || status.innerText !== "200")
        throw Error("A healthy reading must visibly respond with its own treatment");
      if (button.getBoundingClientRect().top !== baseline || !button.isConnected)
        throw Error("The button moved with the ink");
      button.click();
      turn(responseOf(response).duration);
      if (lit() || displaced()) throw Error("The landing outlasted its own duration");
      // A repeated healthy poll is no new landing: where a landing shows its
      // treatment, it shows nothing.
      show("200", response);
      turn(48);
      if (lit() || displaced()) throw Error("A repeated healthy poll replayed the landing");
      button.click();
    }
    if (used !== 6) throw Error("The response blocked the neighboring control");
  } finally {
    // The layer closes on the phase's clock, cancelling a frame it asked of it.
    root.unmount();
    host.remove();
    performance.now = real.now;
    window.requestAnimationFrame = real.request;
    window.cancelAnimationFrame = real.cancel;
  }
}
