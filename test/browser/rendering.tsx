import { Terminal } from "@xterm/xterm";
import { drag, land, until, type Point } from "./runner";

// What the Chrome tier gives every phase: the browser's rendering update
// between tasks, so a page answers a layout change through its observers,
// and the browser's own pointer input, so a press can take pointer capture.
// Each wait here ends only at its condition. On virtual time the
// ResizeObserver still delivers, but xterm never paints, so a tier that
// fell back to virtual time holds the page at xterm's first paint until its
// test's end.

async function observed() {
  const box = document.createElement("div");
  box.style.cssText = "width:100px;height:40px";
  document.body.append(box);
  const widths: number[] = [];
  const observer = new ResizeObserver((entries) => {
    for (const entry of entries) widths.push(entry.contentRect.width);
  });
  observer.observe(box);
  await until("the ResizeObserver's first delivery", () => widths.length > 0);
  box.style.width = "260px";
  await until("the ResizeObserver to deliver the resize", () => widths.at(-1) === 260);
  observer.disconnect();
  box.remove();
}

// xterm suspends its renderer while its host is out of view, as its
// IntersectionObserver reports, and repaints when the host returns.
async function repainted() {
  const host = document.createElement("div");
  host.style.cssText = "width:600px;height:200px";
  document.body.append(host);
  const terminal = new Terminal({ cols: 60, rows: 6 });
  terminal.open(host);
  const rows = host.querySelector(".xterm-rows")!;
  const shows = (text: string) => () => rows.textContent!.includes(text);
  let visible = true;
  const view = new IntersectionObserver((entries) => {
    visible = entries.at(-1)!.isIntersecting;
  });
  view.observe(host);
  terminal.write("before hiding\r\n");
  await until("xterm to paint a line", shows("before hiding"));
  host.style.display = "none";
  await until("the hidden host to leave the view", () => !visible);
  terminal.write("written while hidden\r\n");
  host.style.display = "";
  await until("xterm to repaint the line written while hidden", shows("written while hidden"));
  view.disconnect();
  terminal.dispose();
  host.remove();
}

// A grip that follows the pointer it captured, as a floating window's does.
async function dragged() {
  const grip = document.createElement("div");
  grip.style.cssText = "position:absolute;left:20px;top:300px;width:80px;height:30px;background:#888;touch-action:none";
  document.body.append(grip);
  let captured = false;
  const untrusted: string[] = [];
  let pressed: (Point & { left: number; top: number }) | undefined;
  grip.addEventListener("pointerdown", (event) => {
    if (!event.isTrusted) untrusted.push(event.type);
    grip.setPointerCapture(event.pointerId);
    pressed = { x: event.clientX, y: event.clientY, left: grip.offsetLeft, top: grip.offsetTop };
  });
  grip.addEventListener("gotpointercapture", () => {
    captured = true;
  });
  grip.addEventListener("pointermove", (event) => {
    if (!event.isTrusted) untrusted.push(event.type);
    if (!pressed) return;
    grip.style.left = pressed.left + event.clientX - pressed.x + "px";
    grip.style.top = pressed.top + event.clientY - pressed.y + "px";
  });
  // The pointer ends far outside the grip: only a captured pointer's moves
  // still reach it there.
  await drag({ x: 60, y: 315 }, { x: 400, y: 415 });
  const { left, top } = grip.getBoundingClientRect();
  if (!captured || untrusted.length || left !== 360 || top !== 400)
    throw Error(`The drag left the grip at ${left},${top} (captured ${captured}, untrusted ${untrusted.join() || "none"})`);
  grip.remove();
}

land(
  (async () => {
    await observed();
    await repainted();
    await dragged();
    return `rendered ${innerWidth} px wide`;
  })(),
);
