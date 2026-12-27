// Benchmark page extension. A revision travels through WebKit's actual paint
// in the same JS task as the bar whose presentation it identifies.
const marker = document.createElement("canvas");
marker.width = 84;
marker.height = 4;
marker.style.cssText =
  "position:fixed;top:0;left:0;width:84px;height:4px;pointer-events:none;z-index:2147483647";
document.body.append(marker);
const ink = marker.getContext("2d");
if (!ink) throw new Error("Cannot create capture marker");
const main = document.querySelector("main");
if (!main) throw new Error("Missing benchmark panel");
new MutationObserver(() => {
  const revision = Number(main.dataset.presented);
  if (revision > 0xffffff)
    throw new Error("Revision exceeds the capture marker");
  const code = 0xa000000 + revision;
  for (let i = 0; i < 28; ++i) {
    ink.fillStyle = code & (1 << (27 - i)) ? "white" : "black";
    ink.fillRect(3 * i, 0, 3, 4);
  }
}).observe(main, { attributes: true, attributeFilter: ["data-presented"] });
let last;
let intervals = [];
function sample(now) {
  if (last !== undefined)
    intervals.push([performance.timeOrigin + now, now - last]);
  last = now;
  if (intervals.length === 60) {
    const handlers =
      /** @type {typeof window.webkit.messageHandlers & { benchmark: { postMessage(v: number[][]): void } }} */ (
        window.webkit.messageHandlers
      );
    handlers.benchmark.postMessage(intervals);
    intervals = [];
  }
  requestAnimationFrame(sample);
}
requestAnimationFrame(sample);
// The native fixture drains the final, possibly partial batch before exit.
Reflect.set(window, "benchmarkDrainClock", () => intervals.splice(0));

// Exercise the actual event handler and hit target in the frame on screen.
// Styled runs may split one control's label into several spans.
Reflect.set(window, "benchmarkClick", (/** @type {string} */ label) => {
  for (const row of document.querySelectorAll("main .row")) {
    const offset = row.textContent.indexOf(label);
    if (offset < 0) continue;
    let end = 0;
    for (const run of row.children) {
      end += run.textContent.length;
      if (end <= offset) continue;
      const box = run.getBoundingClientRect();
      const target = document.elementFromPoint(
        box.x + box.width / 2,
        box.y + box.height / 2,
      );
      if (
        !target?.matches("[data-motion-view]") ||
        !run.matches("button:enabled")
      )
        throw new Error("Control is not hittable: " + label);
      target.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          button: 0,
          clientX: box.x + box.width / 2,
          clientY: box.y + box.height / 2,
        }),
      );
      return;
    }
  }
  throw new Error("No displayed control matches " + label);
});
