import type { Presentation } from "@promptctl/motion";
import { frameSamples, intervalMs, type FrameReading } from "./frame-samples";

const capacity = 36;

// [LAW:composability] Each instance follows one producer. The graph has no
// animation loop of its own, so a sleeping scene leaves its last trace intact.
export function frameGraph(host: HTMLElement) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("width", "204");
  svg.setAttribute("height", "38");
  svg.setAttribute("role", "img");
  const title = document.createElementNS(ns, "title");
  const legend = `Average FPS and peak frame latency (time between frames) per ${intervalMs} ms of playback.`;
  title.textContent = legend;
  svg.append(title);

  function row(y: number, color: string, unit: string) {
    const label = document.createElementNS(ns, "text");
    label.setAttribute("x", "88");
    label.setAttribute("y", String(y - 2));
    label.setAttribute("text-anchor", "end");
    label.setAttribute("fill", color);
    label.style.font = "600 12px var(--mono, monospace)";
    label.textContent = `— ${unit}`;
    const axis = document.createElementNS(ns, "path");
    axis.setAttribute("stroke", "#414054");
    axis.setAttribute("d", `M96 ${y}h107`);
    const fill = document.createElementNS(ns, "path");
    fill.setAttribute("fill", color);
    fill.setAttribute("fill-opacity", "0.12");
    const line = document.createElementNS(ns, "path");
    line.setAttribute("fill", "none");
    line.setAttribute("stroke", color);
    line.setAttribute("stroke-width", "1.6");
    line.setAttribute("stroke-linejoin", "round");
    svg.append(label, axis, fill, line);

    return (values: number[], scale: number) => {
      const latest = values[values.length - 1]!;
      label.textContent = `${latest.toFixed(latest < 10 ? 1 : 0)} ${unit}`;
      const high = Math.max(scale, ...values);
      // A short release rehearsal may produce only two or three readings.
      const spacing = 105 / Math.max(1, values.length - 1);
      const points = values.map((v, i) => {
        const x = 201 - (values.length - i - 1) * spacing;
        return `${x.toFixed(1)},${(y - (v / high) * 14).toFixed(1)}`;
      });
      const path = "M" + points.join(" L") + "h2";
      line.setAttribute("d", path);
      fill.setAttribute(
        "d",
        `${path} V${y} H${values.length === 1 ? 201 : 96} Z`,
      );
      return label.textContent;
    };
  }

  const rate = row(17, "#63e5c3", "FPS");
  const latency = row(36, "#ffb37b", "ms peak");
  host.append(svg);
  const history: FrameReading[] = [];
  const samples = frameSamples((reading) => {
    history.push(reading);
    if (history.length > capacity) history.shift();
    const peaks = history.map((r) => r.peakMs);
    const fps = rate(
      history.map((r) => r.fps),
      60,
    );
    const peak = latency(peaks, 33);
    title.textContent = `${fps}, ${peak}. ${legend} Slowest visible frame: ${Math.max(...peaks).toFixed(1)} ms.`;
  });

  document.addEventListener("visibilitychange", samples.pause);
  function frame(id?: number) {
    if (!document.hidden) samples.frame(performance.now(), id);
  }
  return {
    frame,
    pause: samples.pause,
    present<K>(view: Presentation<K>) {
      if (view.state === "current") {
        frame(view.frame.sample);
        if (view.activity === "idle") samples.pause();
      } else if (view.state !== "pending") samples.pause();
    },
    dispose() {
      document.removeEventListener("visibilitychange", samples.pause);
      svg.remove();
    },
  };
}
