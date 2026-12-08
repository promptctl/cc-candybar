// Only the engine is supplied by the fixture. The production page opens,
// identifies and retires each child view and carries each opaque line.
/** @type {(line: string) => void} */
const send = window.bindRenderer({
  line(text) { send(text); },
  attach(child, source, tell) {
    child.document.body.textContent = source.session;
    tell({ ...source, kind: "contentHeight", rows: 1 });
    tell({ kind: "press", revision: 3, at: { row: 0, run: 1 }, ctrl: true, shift: false, alt: false, button: 0 });
    return () => child.document.body.replaceChildren();
  },
});
