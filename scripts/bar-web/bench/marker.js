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
const draw = window.present;
/** @type {Parameters<typeof draw>[0] | undefined} */
let displayed;
window.present = async (frame) => {
  if (frame.revision > 0xffffff)
    throw new Error("Revision exceeds the capture marker");
  await draw(frame);
  displayed = frame;
  const code = 0xa000000 + frame.revision;
  for (let i = 0; i < 28; ++i) {
    ink.fillStyle = code & (1 << (27 - i)) ? "white" : "black";
    ink.fillRect(3 * i, 0, 3, 4);
  }
};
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
  const bar = document.querySelector("main");
  if (!bar || !displayed) throw Error("No panel frame");
  const box = bar.getBoundingClientRect();
  const style = getComputedStyle(bar);
  const cell = parseFloat(style.fontSize) * 0.60205;
  const height = parseFloat(style.lineHeight);
  for (const [index, row] of displayed.rows.entries()) {
    const text = row.runs.map((run) => run.text).join("");
    const offset = text.indexOf(label);
    if (offset < 0) continue;
    bar.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        button: 0,
        clientX: box.left + (offset + 0.5) * cell,
        clientY: box.top + (index + 0.5) * height,
      }),
    );
    return;
  }
  throw new Error("No displayed control matches " + label);
});
