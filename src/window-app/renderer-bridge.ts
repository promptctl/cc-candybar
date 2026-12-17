import type {
  PageCommand,
  PanelAttachment,
  PanelEvent,
  PanelInput,
  PeerEvent,
} from "../bar-window/panel-protocol.js";

type Attach = Extract<PanelAttachment, { kind: "attachPanel" }>;
type PageEvent =
  | PanelEvent
  | PanelInput
  | Extract<PeerEvent, { kind: "contentHeight" }>;
type PanelUpdate = Extract<
  PageCommand,
  { kind: "panelMetrics" | "panelPointer" | "panelState" | "panelHandoff" }
>;
interface AttachedView {
  dispose(): void;
  update?(message: PanelUpdate): void;
}
export interface RendererPage {
  line(text: string): void;
  attach(
    child: Window,
    source: Attach,
    tell: (event: PageEvent) => void,
  ): AttachedView | (() => void);
}

// The native helper retains the owner even with no attached windows. Its
// child WebViews can use the same renderer objects and their own DOMs.
export class RendererBridge {
  private renderer?: RendererPage;
  private readonly panels = new Map<
    string,
    AttachedView & { source: Attach }
  >();

  get bound(): boolean {
    return this.renderer !== undefined;
  }

  bind(renderer: RendererPage): (line: string) => void {
    if (this.renderer) throw new Error("This page already owns a renderer");
    this.renderer = renderer;
    return (line) =>
      window.webkit.messageHandlers.renderer.postMessage({
        kind: "rendererLine",
        line,
      });
  }

  receive(message: Exclude<PageCommand, { kind: "frame" | "metrics" }>): void {
    if (!this.renderer) throw new Error("Renderer page has no engine");
    if (message.kind === "rendererLine") {
      this.renderer.line(message.line);
      return;
    }
    const current = this.panels.get(message.attachment);
    if (message.kind === "detachPanel") {
      if (
        current?.source.session === message.session &&
        current.source.generation === message.generation
      ) {
        this.panels.delete(message.attachment);
        current.dispose();
      }
      return;
    }
    if (
      message.kind === "panelHandoff" ||
      message.kind === "panelMetrics" ||
      message.kind === "panelPointer" ||
      message.kind === "panelState"
    ) {
      if (
        current?.source.session === message.session &&
        current.source.generation === message.generation
      )
        current.update?.(message);
      return;
    }
    if (current) throw new Error("Duplicate panel attachment");
    const child = window.open("about:blank", "_blank");
    if (!child) throw new Error("WebKit refused the related window");
    let view: AttachedView | (() => void);
    try {
      view = this.renderer.attach(child, message, (event) =>
        child.webkit.messageHandlers.renderer.postMessage(event),
      );
    } catch (error) {
      child.close();
      throw error;
    }
    this.panels.set(message.attachment, {
      source: message,
      update: typeof view === "function" ? undefined : view.update,
      dispose: () => {
        try {
          typeof view === "function" ? view() : view.dispose();
        } finally {
          child.close();
        }
      },
    });
  }
}
