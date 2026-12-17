import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { partKey } from "../../src/render/part";
import { COMPONENTS, type Component } from "../../src/render/response";
import { MotionLayer } from "../../src/window-app/motion";

// Drive only observed readings. There is no switch or departing picture.
export async function recovery() {
  const host = document.createElement("div");
  host.style.cssText = "position:relative;display:flex;width:400px;line-height:22px";
  document.body.append(host);
  const root = createRoot(host);
  const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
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
  try {
    for (const response of [COMPONENTS, ["flash"], ["recoil"]] as const) {
      show("503", response);
      const button = host.querySelector("button")!;
      const canvas = host.querySelector("canvas")!;
      const status = host.querySelector<HTMLElement>("[data-motion=check]")!;
      const top = status.getBoundingClientRect().top;
      const baseline = button.getBoundingClientRect().top;
      const lit = () => canvas.getContext("2d")!.getImageData(0,0,canvas.width,canvas.height)
        .data.some((v,i) => i % 4 === 3 && v > 0);
      show("200", response);
      await wait(48);
      if (lit() !== response.some(c=>c==="flash") || status.innerText !== "200" ||
          (status.getBoundingClientRect().top > top) !== response.some(c=>c==="recoil"))
        throw Error("A healthy reading must visibly respond with its own treatment");
      if (button.getBoundingClientRect().top !== baseline || !button.isConnected)
        throw Error("The button moved with the ink");
      button.click();
      await wait(300);
      show("200", response);
      await wait(560);
      if (lit() || status.getBoundingClientRect().top !== top)
        throw Error("A repeated healthy poll replayed the landing");
      button.click();
    }
    if (used !== 6) throw Error("The response blocked the neighboring control");
  } finally {
    root.unmount();
    host.remove();
  }
}
