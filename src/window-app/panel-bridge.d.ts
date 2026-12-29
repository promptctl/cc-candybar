import type {
  PanelEvent,
  PanelInput,
  PanelFrame,
  PeerEvent,
} from "../bar-window/panel-protocol.js";

import type { RendererPage } from "./renderer-bridge.js";
import type { FrameSource } from "./animation-scheduler.js";
import type { CanvasHost } from "./metal-canvas.js";

declare global {
  interface Window {
    readonly webkit: {
      readonly messageHandlers: {
        readonly toRenderer: { postMessage(text: string): Promise<string> };
        readonly displayFrame?: FrameSource;
        readonly metalFrame?: CanvasHost;
        readonly renderer: {
          postMessage(
            message:
              | PanelEvent
              | PanelInput
              | Extract<PeerEvent, { kind: "contentHeight" | "panelLost" }>,
          ): void;
        };
        readonly panel: { postMessage(message: PanelEvent): void };
      };
    };
    receiveLink(text: string): string;
    bindRenderer(renderer: RendererPage): void;
    receiveWindow(message: unknown): void | Promise<void>;
    present(frame: PanelFrame): void;
    metrics(height: number, width: number): void;
  }
}
