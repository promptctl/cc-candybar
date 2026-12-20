/* global window, TextEncoder */
// Installed only in the isolated, packaged WebKit fixture. Record the
// production renderer and wire at their real boundaries.
const tally = {
  samples: 0,
  changed: 0,
  views: 0,
  notices: 0,
  frames: 0,
  frameBytes: 0,
  expectedCharacterDataChanges: {},
  activations: 0,
  paletteWrites: 0,
  paletteInstalls: 0,
  samplesInHiddenDocument: 0,
  rafRequestsInHiddenDocument: 0,
  rafCallbacksInHiddenDocument: 0,
  panelState: null,
  commands: {},
};
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const changedGraphemeSlots = (before, after) => {
  const prior = Array.from(graphemes.segment(before), (item) => item.segment);
  const next = Array.from(graphemes.segment(after), (item) => item.segment);
  let changed = 0;
  for (let index = 0; index < Math.max(prior.length, next.length); index++)
    if (prior[index] !== next[index]) changed++;
  return changed;
};
// [LAW:no-shared-mutable-globals] Keep DOM observation state private to one
// fixture-owned boundary; probes exchange snapshots rather than live objects.
const paintObservation = (() => {
  let sequence = 0;
  let firstSequence = 0;
  let main;
  let retained = [];
  let observer;
  let characterDataObserved = true;
  let characterDataChanges = 0;
  let firstCharacterDataChanges = 0;
  const events = [];
  const recordMutations = (records) => {
    for (const [index, record] of records.entries()) {
      if (record.type === "childList")
        remember({ type: "childList", added: record.addedNodes.length });
      else if (characterDataObserved && record.type === "characterData") {
        characterDataChanges++;
        remember({
          type: "characterData",
          oldValue: record.oldValue,
          value: record.target.data,
          parentClass: record.target.parentElement?.className ?? null,
          row:
            record.target.parentElement
              ?.closest(".row")
              ?.getAttribute("data-row") ?? null,
          run:
            record.target.parentElement
              ?.closest("[data-run]")
              ?.getAttribute("data-run") ?? null,
        });
      } else if (record.type === "attributes") {
        // MutationObserver delivers a batch. A synchronous restore and
        // reinstall can change the same attribute twice before delivery.
        const next = records
          .slice(index + 1)
          .find(
            (later) =>
              later.type === "attributes" &&
              later.target === record.target &&
              later.attributeName === record.attributeName,
          );
        remember({
          type: "attributes",
          name: record.attributeName,
          tag: record.target.nodeName,
          id: record.target.id,
          className: record.target.className,
          oldValue: record.oldValue,
          value: next
            ? next.oldValue
            : record.target.getAttribute(record.attributeName),
        });
      }
    }
  };
  const stopObservation = () => {
    if (!observer) return;
    // [LAW:nothing-unseen] Disconnect discards undelivered records; drain the
    // observer before ending or replacing this measured interval.
    recordMutations(observer.takeRecords());
    observer.disconnect();
    observer = undefined;
  };
  const remember = (event) => {
    events.push({ sequence: ++sequence, ...event });
    if (events.length > 256) events.shift();
  };
  return Object.freeze({
    begin(target, observeCharacterData = true) {
      if (!target?.ownerDocument)
        throw new Error("the WebKit paint observer has no main element");
      stopObservation();
      main = target;
      characterDataObserved = observeCharacterData;
      retained = [...target.querySelectorAll("[data-run]")];
      firstSequence = sequence;
      firstCharacterDataChanges = characterDataChanges;
      const MutationObserver =
        target.ownerDocument.defaultView?.MutationObserver;
      if (!MutationObserver)
        throw new Error("the WebKit paint observer has no MutationObserver");
      observer = new MutationObserver(recordMutations);
      observer.observe(target, {
        childList: true,
        attributes: true,
        attributeOldValue: true,
        characterData: observeCharacterData,
        characterDataOldValue: observeCharacterData,
        subtree: true,
      });
      return {
        firstSequence,
        firstCharacterDataChanges,
        children: retained.length,
        view: target.className,
      };
    },
    finish() {
      if (!main || !observer)
        throw new Error("the WebKit paint observer was not started");
      stopObservation();
      const earliestSequence = events[0]?.sequence ?? sequence + 1;
      const mutations = events.filter(
        (event) => event.sequence > firstSequence,
      );
      const result = {
        mutationsComplete: firstSequence >= earliestSequence - 1,
        mutations,
        added: mutations.reduce(
          (sum, event) => sum + (event.type === "childList" ? event.added : 0),
          0,
        ),
        characterDataChanges: characterDataObserved
          ? characterDataChanges - firstCharacterDataChanges
          : null,
        characterDataObserved,
        retained: retained.every((node) => node.isConnected),
        view: main.className,
      };
      main = undefined;
      retained = [];
      observer = undefined;
      return result;
    },
  });
})();
Object.defineProperty(window, "candybarTestPaintObservation", {
  value: paintObservation,
});
Object.defineProperty(window, "wheelStats", { value: tally });
// [LAW:verifiable-goals] Count local samples and their spacing without the
// glyph comparison and palette serialization used by the correctness checks.
/** @type {number[] | null} */
let sampleTimes = null;
/** @type {number[]} */
let sampleCosts = [];
let textChanges = 0;
let textObserver;
Object.defineProperty(window, "wheelInterval", {
  value: {
    begin(main) {
      sampleTimes = [];
      sampleCosts = [];
      textChanges = 0;
      const Observer = main.ownerDocument.defaultView.MutationObserver;
      textObserver = new Observer((records) => {
        textChanges += records.length;
      });
      textObserver.observe(main, {
        characterData: true,
        subtree: true,
      });
      return { at: performance.now(), stats: structuredClone(tally) };
    },
    end() {
      textChanges += textObserver.takeRecords().length;
      textObserver.disconnect();
      const result = {
        at: performance.now(),
        stats: structuredClone(tally),
        sampleTimes,
        sampleCosts,
        textChanges,
      };
      sampleTimes = null;
      sampleCosts = [];
      return result;
    },
  },
});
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
/** @type {{ visibilityState: string }} */
let childDocument;
// This fixture changes only colors and equal-width spinner glyphs. Compare
// the requested colors independently of the canvas writes that publish them.
const paletteOf = (paint) =>
  JSON.stringify(
    paint.rows.map((row) => row.runs.map((run) => [run.fg, run.bg])),
  );
let installedView;
let palette;
const createPanel = window.open.bind(window);
window.open = (...args) => {
  const panel = createPanel(...args);
  if (!panel) return panel;
  const doc = panel.document;
  childDocument = doc;
  // [LAW:one-source-of-truth] The opener owns one reference to the attached test child.
  Object.defineProperties(window, {
    wheelChildWindow: { configurable: true, value: panel },
    wheelChildDocument: { configurable: true, value: doc },
  });
  const requestFrame = panel.requestAnimationFrame.bind(panel);
  panel.requestAnimationFrame = (callback) => {
    if (doc.visibilityState === "hidden") tally.rafRequestsInHiddenDocument++;
    return requestFrame((time) => {
      if (doc.visibilityState === "hidden")
        tally.rafCallbacksInHiddenDocument++;
      return callback(time);
    });
  };
  const getCanvas = doc.getCSSCanvasContext.bind(doc);
  const observed = new WeakSet();
  doc.getCSSCanvasContext = (type, name, ...args) => {
    if (name === "candybar-ink") {
      tally.paletteInstalls++;
      // A resize can reinstall the semantic view between two local samples.
      if (installedView) palette = paletteOf(installedView);
    }
    const context = getCanvas(type, name, ...args);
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
      changed(session, leaving) {
        tally.notices++;
        ports.changed(session, leaving);
      },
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
    return {
      ...engine,
      view(session, pointer) {
        tally.views++;
        const view = engine.view(session, pointer);
        installedView = view;
        if (view.canvas.kind !== "sampled") return view;
        const sampled = view.canvas;
        return {
          ...view,
          canvas: {
            kind: "sampled",
            sample() {
              if (freeze.active && retainedPaint) return retainedPaint;
              const started = sampleTimes === null ? 0 : performance.now();
              const paint = sampled.sample();
              const documentVisibility = childDocument.visibilityState;
              if (documentVisibility === "hidden")
                tally.samplesInHiddenDocument++;
              if (paint) {
                if (sampleTimes !== null) {
                  const finished = performance.now();
                  sampleTimes.push(finished);
                  sampleCosts.push(finished - started);
                  retainedPaint = paint;
                  tally.samples++;
                  return paint;
                }
                if (retainedPaint) {
                  for (const [rowIndex, row] of paint.rows.entries()) {
                    const previousRow = retainedPaint.rows[rowIndex];
                    if (!previousRow) continue;
                    const previousText = previousRow.runs
                      .map((run) => run.text)
                      .join("");
                    const nextText = row.runs.map((run) => run.text).join("");
                    const changes = changedGraphemeSlots(
                      previousText,
                      nextText,
                    );
                    if (changes > 0) {
                      const key = String(rowIndex);
                      tally.expectedCharacterDataChanges[key] =
                        (tally.expectedCharacterDataChanges[key] ?? 0) +
                        changes;
                    }
                  }
                }
                retainedPaint = paint;
                tally.samples++;
                const next = paletteOf(paint);
                if (next !== palette) tally.changed++;
                palette = next;
              }
              return paint;
            },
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
  if (event.kind === "panelState") tally.panelState = event.state;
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
