import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { partKey } from "../../src/render/part";
import { COMPONENTS, responseOf, type Component } from "../../src/render/response";
import { MotionLayer } from "../../src/window-app/motion";
import { nextFrame, until } from "./runner";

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
      // The recoil lasts a few frames, so it is seen on every frame the
      // layer draws rather than on frames the phase happens to sample.
      let displaced = false;
      const drawn = new MutationObserver(() => {
        displaced ||= status.getBoundingClientRect().top > top;
      });
      drawn.observe(status, { attributes: true, attributeFilter: ["style"] });
      const flash = response.includes("flash");
      const recoil = response.includes("recoil");
      show("200", response);
      await until("the healthy reading shows its treatment", () => (!flash || lit()) && (!recoil || displaced));
      if (lit() !== flash || status.innerText !== "200")
        throw Error("A healthy reading must visibly respond with its own treatment");
      if (button.getBoundingClientRect().top !== baseline || !button.isConnected)
        throw Error("The button moved with the ink");
      button.click();
      await until("the landing settles", () => !lit() && status.getBoundingClientRect().top === top);
      // Recoil starts and ends at rest, so only the whole landing shows
      // whether it moved.
      if (displaced !== recoil) throw Error("A healthy reading must visibly respond with its own treatment");
      // A replay would show from its first frames. Watch the repeated poll
      // for as long as the landing itself lasts.
      displaced = false;
      show("200", response);
      const repeated = performance.now();
      while (performance.now() - repeated < responseOf(response).duration) {
        await nextFrame();
        if (lit() || displaced) throw Error("A repeated healthy poll replayed the landing");
      }
      drawn.disconnect();
      button.click();
    }
    if (used !== 6) throw Error("The response blocked the neighboring control");
  } finally {
    root.unmount();
    host.remove();
  }
}
