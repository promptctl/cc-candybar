import type { WindowEngineFactory } from "../bar-window/page-engine.js";
import type {
  PageCommand,
  PanelEvent,
  PanelInput,
  PanelFrame,
  PeerEvent,
} from "../bar-window/panel-protocol.js";

import type { PageOwner } from "./renderer-bridge.js";

declare global {
  interface Window {
    readonly CandybarRenderer: { windowEngineOf: WindowEngineFactory };
    readonly webkit: {
      readonly messageHandlers: {
        readonly toPanels?: { postMessage(text: string): Promise<string> };
        readonly toRenderer: { postMessage(text: string): Promise<string> };
        readonly renderer: {
          postMessage(
            message:
              | PanelEvent
              | PanelInput
              | Extract<PageCommand, { kind: "rendererLine" }>
              | Extract<PeerEvent, { kind: "contentHeight" }>,
          ): void;
        };
        readonly panel: { postMessage(message: PanelEvent): void };
      };
    };
    receiveLink(text: string): string;
    bindRenderer(renderer: PageOwner): (line: string) => void;
    receiveWindow(message: unknown): void | Promise<void>;
    present(frame: PanelFrame): void;
    metrics(height: number, width: number): void;
  }
}
