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
  paletteWrites: 0,
  commands: {},
};
Object.defineProperty(window, "wheelStats", { value: tally });
let counterReply;
Object.defineProperty(window, "wheelCounterReply", { get: () => counterReply });
let retainedPaint;
const freeze = {
  active: false,
  get rows() {
    return retainedPaint?.rows;
  },
};
Object.defineProperty(window, "wheelFreeze", { value: freeze });
const createPanel = window.open.bind(window);
window.open = (...args) => {
  const panel = createPanel(...args);
  if (!panel) return panel;
  const doc = panel.document;
  const getCanvas = doc.getCSSCanvasContext.bind(doc);
  const observed = new WeakSet();
  doc.getCSSCanvasContext = (...args) => {
    const context = getCanvas(...args);
    if (context && !observed.has(context)) {
      observed.add(context);
      for (const method of ["fillRect", "clearRect", "drawImage"]) {
        const write = context[method].bind(context);
        context[method] = (...args) => {
          tally.paletteWrites++;
          return write(...args);
        };
      }
    }
    return context;
  };
  return panel;
};
const original = window.CandybarRenderer;
window.CandybarRenderer = {
  ...original,
  windowEngineOf(ports) {
    const engine = original.windowEngineOf({
      ...ports,
      send(line) {
        const message = JSON.parse(line);
        const reply = message.output?.reply;
        if (reply?.kind === "stats")
          counterReply = {
            n: message.n,
            drawn: reply.stats.framesDrawn,
          };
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
