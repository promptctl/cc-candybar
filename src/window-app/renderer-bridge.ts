import type {
  PageCommand,
  PanelAttachment,
  PanelEvent,
  PanelInput,
  PeerEvent,
} from "../bar-window/panel-protocol.js";

type Attach = Extract<PanelAttachment, { kind: "attachPanel" }>;
type Height = Extract<PeerEvent, { kind: "contentHeight" }>;
type PageEvent =
  | PanelEvent
  | PanelInput
  | Height
  | Extract<PeerEvent, { kind: "panelLost" }>;
type PanelUpdate = Exclude<
  Extract<PageCommand, { attachment: string }>,
  PanelAttachment
>;
interface AttachedView {
  ready(): Promise<void>;
  dispose(): void;
  update(message: PanelUpdate): void | Promise<void>;
}
export interface RendererPage {
  measure(source: Attach, tell: (event: Height) => void): () => void;
  attach(
    child: Window,
    source: Attach,
    tell: (event: PageEvent) => void,
    nextPress: () => number,
    previousRows: number,
  ): AttachedView;
}

interface Attachment {
  source: Attach;
  sequence: number;
  rows: number;
  // [LAW:one-source-of-truth] A hidden panel keeps the offset until a
  // returning document has taken it. A cancelled return cannot replace it.
  scrollTop?: number;
  stopMeasuring: () => void;
  metrics?: Extract<PanelUpdate, { kind: "panelMetrics" }>;
  handoff?: Extract<PanelUpdate, { kind: "panelHandoff" }>;
}

// One visit of one attachment to the display: its own document and view.
interface Shown {
  panel: Attachment;
  child: Window;
  view: AttachedView;
}

// [LAW:one-source-of-truth] Placement outlives a document. The attachment
// keeps the cell size and press sequence, never a hidden DOM or its handlers.
export class RendererBridge {
  private renderer?: RendererPage;
  private readonly panels = new Map<string, Attachment>();
  // [LAW:single-enforcer] Native has one display, so the page shows at most
  // one document. The host detaches one session before it attaches the next,
  // and native empties its window on the detach, so a return ends whatever
  // visit the page was showing rather than waiting for the old session's hide.
  private shown?: Shown;

  get bound(): boolean {
    return this.renderer !== undefined;
  }

  bind(renderer: RendererPage): void {
    if (this.bound) throw new Error("This page already owns a renderer");
    this.renderer = renderer;
  }

  private measure(panel: Attachment): void {
    panel.stopMeasuring = this.renderer!.measure(panel.source, (event) => {
      panel.rows = event.rows;
      window.webkit.messageHandlers.renderer.postMessage(event);
    });
  }

  private close(panel: Attachment): void {
    const current = this.shown;
    if (current?.panel !== panel) return;
    this.shown = undefined;
    try {
      current.view.dispose();
    } finally {
      current.child.close();
    }
  }

  // A visit ends: the session's next visit returns to its scroll offset, and
  // its height is measured without a document until then.
  private leave(shown: Shown): void {
    const { panel } = shown;
    panel.scrollTop ??= shown.child.document.body.scrollTop;
    this.close(panel);
    if (!panel.rows) this.measure(panel);
  }

  private async open(
    panel: Attachment,
    state: Extract<PanelUpdate, { kind: "panelState" }>,
  ) {
    if (this.shown) this.leave(this.shown);
    const child = window.open("about:blank", "_blank");
    if (!child) throw new Error("WebKit refused the related window");
    panel.stopMeasuring();
    try {
      const view = this.renderer!.attach(
        child,
        panel.source,
        (event) => {
          if (event.kind === "contentHeight") panel.rows = event.rows;
          child.webkit.messageHandlers.renderer.postMessage(event);
        },
        () => ++panel.sequence,
        panel.rows,
      );
      this.shown = { panel, child, view };
      if (panel.metrics) await view.update(panel.metrics);
      if (panel.handoff) {
        const handoff = panel.handoff;
        panel.handoff = undefined;
        await view.update(handoff);
      }
      await view.update(state);
      await view.ready();
      // [LAW:no-ambient-temporal-coupling] The browser can clamp a saved
      // offset to the new content only after the rows have been laid out.
      if (this.shown?.child === child && panel.scrollTop !== undefined) {
        child.document.body.scrollTop = panel.scrollTop;
        delete panel.scrollTop;
      }
    } catch (error) {
      if (this.shown?.child === child) this.close(panel);
      else child.close();
      throw error;
    }
  }

  receive(
    message: Exclude<PageCommand, { kind: "frame" | "metrics" }>,
  ): void | Promise<void> {
    if (!this.renderer) throw new Error("This page cannot open panels");
    const panel = this.panels.get(message.attachment);
    if (message.kind === "attachPanel") {
      if (panel) throw new Error("Duplicate panel attachment");
      const attached = {
        source: message,
        sequence: 0,
        rows: 0,
        stopMeasuring: () => {},
      };
      this.panels.set(message.attachment, attached);
      this.measure(attached);
      return;
    }
    // [LAW:single-enforcer] No control for an old attachment can reach
    // the next document in the same session.
    if (
      panel?.source.session !== message.session ||
      panel.source.generation !== message.generation
    )
      return;
    if (message.kind === "detachPanel") {
      this.panels.delete(message.attachment);
      panel.stopMeasuring();
      this.close(panel);
      return;
    }
    const shown = this.shown?.panel === panel ? this.shown : undefined;
    if (message.kind === "panelMetrics") panel.metrics = message;
    if (message.kind === "panelHandoff" && !shown) {
      if (message.handoff.direction === "web") panel.handoff = message;
      else if (message.handoff.seed === panel.handoff?.handoff.seed)
        panel.handoff = undefined;
      return;
    }
    if (message.kind === "panelState") {
      if (message.state === "hidden" || message.state === "unavailable") {
        if (shown) this.leave(shown);
        return;
      }
      if (!shown && message.state === "covered")
        return this.open(panel, message);
    }
    return shown?.view.update(message);
  }
}
