/* global window, TextEncoder */
// Installed only in the isolated, packaged WebKit fixture. Record the
// production renderer and wire at their real boundaries.
const tally = {
  samples: 0,
  changed: 0,
  views: 0,
  frames: 0,
  frameBytes: 0,
  activations: 0,
  commands: {},
};
Object.defineProperty(window, "wheelStats", { value: tally });
let retainedPaint;
const freeze = {
  active: false,
  get rows() {
    return retainedPaint?.rows;
  },
};
Object.defineProperty(window, "wheelFreeze", { value: freeze });
const original = window.CandybarRenderer;
window.CandybarRenderer = {
  ...original,
  windowEngineOf(ports) {
    const engine = original.windowEngineOf({
      ...ports,
      send(line) {
        const message = JSON.parse(line);
        for (const frame of message.output?.frames ?? []) {
          tally.frames++;
          tally.frameBytes += new TextEncoder().encode(
            JSON.stringify(frame),
          ).length;
        }
        ports.send(line);
      },
    });
    let palette;
    return {
      ...engine,
      view(session, pointer) {
        tally.views++;
        const view = engine.view(session, pointer);
        if (!view.sample) return view;
        return {
          ...view,
          sample() {
            if (freeze.active && retainedPaint) return retainedPaint;
            const paint = view.sample();
            if (paint) {
              retainedPaint = paint;
              tally.samples++;
              const next = paint.rows
                .flatMap((row) =>
                  row.runs.map((run) => (run.fg ?? "") + (run.bg ?? "")),
                )
                .join("/");
              if (next !== palette) tally.changed++;
              palette = next;
            }
            return paint;
          },
        };
      },
    };
  },
};
const pageInput = window.receiveWindow;
window.receiveWindow = (message) => {
  const event =
    message.kind === "rendererLine" ? JSON.parse(message.line) : message;
  const key = event.input?.event?.kind ?? event.kind;
  tally.commands[key] = (tally.commands[key] ?? 0) + 1;
  if (key === "click") tally.activations++;
  if (message.kind === "frame") {
    tally.frames++;
    tally.frameBytes += new TextEncoder().encode(
      JSON.stringify(message),
    ).length;
  }
  return pageInput(message);
};

// A single clickable label can cross many differently colored rich runs.
// Locate the visible label in its row and press the run under its middle.
window.wheelButton = (doc, label) => {
  for (const row of doc.querySelectorAll("main .row")) {
    const start = row.textContent.indexOf(label);
    if (start < 0) continue;
    const at = start + Math.floor(label.length / 2);
    let end = 0;
    for (const run of row.children) {
      end += run.textContent.length;
      if (end > at) return run.matches('[role="button"]') ? run : null;
    }
  }
  return null;
};
