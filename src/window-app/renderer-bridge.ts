import type {
  PageCommand,
  PanelAttachment,
  PanelEvent,
  PeerEvent,
} from "../bar-window/panel-protocol.js";

type Attach = Extract<PanelAttachment, { kind: "attachPanel" }>;
type PageEvent = PanelEvent | Extract<PeerEvent, { kind: "contentHeight" }>;
export interface RendererPage {
  line(text: string): void;
  attach(
    child: Window,
    source: Attach,
    tell: (event: PageEvent) => void,
  ): () => void;
}

// The native helper retains the owner even with no attached windows. Its
// child WebViews can use the same renderer objects and their own DOMs.
export class RendererBridge {
  private renderer?: RendererPage;
  private readonly panels = new Map<
    string,
    { source: Attach; dispose: () => void }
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
    if (current) throw new Error("Duplicate panel attachment");
    const child = window.open("about:blank", "_blank");
    if (!child) throw new Error("WebKit refused the related window");
    const dispose = this.renderer.attach(child, message, (event) =>
      child.webkit.messageHandlers.renderer.postMessage(event),
    );
    this.panels.set(message.attachment, {
      source: message,
      dispose: () => {
        try {
          dispose();
        } finally {
          child.close();
        }
      },
    });
  }
}
