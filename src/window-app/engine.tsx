import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { FrameRows } from "./rows.js";
import type { RendererBridge } from "./renderer-bridge.js";

export function bindWebKitEngine(bridge: RendererBridge): void {
  const views = new Map<string, Set<() => void>>();
  const engine = window.CandybarRenderer.windowEngineOf({
    send: (line) => send(line),
    monotonic: () => window.performance.now(),
    warn: (reason) => console.warn(reason),
    ended: (reason) => {
      throw new Error(reason);
    },
    changed: (session) => {
      for (const schedule of views.get(session) ?? []) schedule();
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
        try {
          const rows = engine.rows(source.session);
          flushSync(() => root.render(<FrameRows rows={rows} />));
          if (height !== rows.length) {
            height = rows.length;
            tell({ ...source, kind: "contentHeight", rows: height });
          }
        } catch (error) {
          const message = `Could not draw session ${source.session}: ${String(error)}`;
          console.error(message);
          root.render(<div role="alert">{message}</div>);
          if (height !== 1) {
            height = 1;
            tell({ ...source, kind: "contentHeight", rows: 1 });
          }
        }
      };
      paint();
      // The child owns its repaint. Several completed renderer turns before
      // its next display refresh still produce one paint at the latest state.
      let pending: number | undefined;
      const schedule = () => {
        pending ??= child.requestAnimationFrame(() => {
          pending = undefined;
          paint();
        });
      };
      const sessionViews = views.get(source.session) ?? new Set<() => void>();
      sessionViews.add(schedule);
      views.set(source.session, sessionViews);
      return () => {
        if (pending !== undefined) child.cancelAnimationFrame(pending);
        sessionViews.delete(schedule);
        if (!sessionViews.size) views.delete(source.session);
        root.unmount();
      };
    },
  });
}
