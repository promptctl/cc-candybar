import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { FrameRows } from "./rows.js";
import type { RendererBridge } from "./renderer-bridge.js";

export function bindWebKitEngine(bridge: RendererBridge): void {
  const views = new Set<() => void>();
  const engine = window.CandybarRenderer.windowEngineOf({
    send: (line) => send(line),
    monotonic: () => window.performance.now(),
    warn: (reason) => console.warn(reason),
    ended: (reason) => {
      throw new Error(reason);
    },
    changed: () => {
      for (const paint of views) paint();
    },
  });
  const send = bridge.bind({
    line: engine.receive,
    attach(child, source, tell) {
      const doc = child.document;
      doc.title = "Claude Code statusline";
      const sheet = doc.createElement("link");
      sheet.rel = "stylesheet";
      sheet.href = new URL("panel.css", document.baseURI).href;
      doc.head.append(sheet);
      const bar = doc.createElement("main");
      doc.body.append(bar);
      const root = createRoot(bar);
      let height = -1;
      const paint = () => {
        const rows = engine.rows(source.session);
        flushSync(() => root.render(<FrameRows rows={rows} />));
        if (height !== rows.length) {
          height = rows.length;
          tell({ ...source, kind: "contentHeight", rows: height });
        }
      };
      paint();
      views.add(paint);
      return () => {
        views.delete(paint);
        root.unmount();
      };
    },
  });
}
