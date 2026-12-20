// Only the engine is supplied by the fixture. The production page opens,
// identifies and retires each child view and carries each opaque line.
/** @type {Map<string, () => void>} */
const pressFor = new Map();
/** @type {(line: string) => void} */
const send = window.bindRenderer({
  line(text) {
    if (text === "burst") {
      const press = pressFor.get("alpha-1");
      if (!press) throw new Error("Missing burst target");
      for (let count = 0; count < 1200; count++) press();
    }
    if (text.startsWith("press ")) {
      const press = pressFor.get(text.slice(6));
      if (!press) throw new Error("Missing attached child");
      press();
    }
    send(text);
  },
  attach(child, source, tell) {
    child.document.body.textContent = source.session;
    tell({ ...source, kind: "contentHeight", rows: 1 });
    const press = () =>
      tell({
        kind: "press",
        revision: 3,
        at: { row: 0, run: 1 },
        ctrl: true,
        shift: false,
        alt: false,
        button: 0,
      });
    pressFor.set(source.attachment, press);
    press();
    return {
      update() {},
      dispose() {
        pressFor.delete(source.attachment);
        child.document.body.replaceChildren();
      },
    };
  },
});
