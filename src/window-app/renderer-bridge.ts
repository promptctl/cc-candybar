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
type PanelUpdate = Exclude<
  Extract<PageCommand, { attachment: string }>,
  PanelAttachment
>;
interface AttachedView {
  dispose(): void;
  update(message: PanelUpdate): void;
}
export interface RendererPage {
  line(text: string): void;
  attach(
    child: Window,
    source: Attach,
    tell: (event: PageEvent) => void,
  ): AttachedView;
}

// The native helper retains the owner even with no attached windows. Its
// child WebViews can use the same renderer objects and their own DOMs.
export class RendererBridge {
  private renderer?: RendererPage;
  private readonly panels = new Map<
    string,
    { source: Attach; child: Window; view: AttachedView }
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
    // [LAW:single-enforcer] An update and a detach name the same owner.
    // A retired generation can do neither to a replacement panel.
    if (message.kind !== "attachPanel") {
      if (
        current?.source.session !== message.session ||
        current.source.generation !== message.generation
      )
        return;
      if (message.kind !== "detachPanel") return current.view.update(message);
      this.panels.delete(message.attachment);
      try {
        current.view.dispose();
      } finally {
        current.child.close();
      }
      return;
    }
    if (current) throw new Error("Duplicate panel attachment");
    const child = window.open("about:blank", "_blank");
    if (!child) throw new Error("WebKit refused the related window");
    try {
      const view = this.renderer.attach(child, message, (event) =>
        child.webkit.messageHandlers.renderer.postMessage(event),
      );
      this.panels.set(message.attachment, { source: message, child, view });
    } catch (error) {
      child.close();
      throw error;
    }
  }
}
