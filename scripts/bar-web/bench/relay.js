// Only the engine is supplied by the fixture. The production page measures
// and retires each unplaced attachment and carries each opaque line.
/** @type {Map<string, () => void>} */
const reportFor = new Map();
/** @type {(line: string) => void} */
const send = window.bindRenderer({
  line(text) {
    if (text === "burst" || text.startsWith("report ")) {
      const link = window.webkit.messageHandlers.toPanels;
      if (!link) throw new Error("Socket delivered to the panel process");
      void link.postMessage(text);
    }
    send(text);
  },
  measure(source, tell) {
    tell({ ...source, kind: "contentHeight", rows: 1 });
    const report = () => tell({ ...source, kind: "contentHeight", rows: 2 });
    reportFor.set(source.attachment, report);
    return () => {
      reportFor.delete(source.attachment);
    };
  },
  attach() {
    throw new Error("An unplaced attachment opened a document");
  },
});
// Test commands travel to the panel owner independently of the echo.
window.receiveLink = (text) => {
  if (text === "burst") {
    const report = reportFor.get("alpha-1");
    if (!report) throw new Error("Missing burst target");
    for (let count = 0; count < 1200; count++) report();
  }
  if (text.startsWith("report ")) {
    const report = reportFor.get(text.slice(7));
    if (!report) throw new Error("Missing attachment");
    report();
  }
  return "";
};
