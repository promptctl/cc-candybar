import { controls, type BarSurface } from "./controls";
import { diagnosticMessage } from "../../src/utils/describe-value";
import type { Cell, Display, Guide, Playback } from "../guide-api";
import type { LiveSource } from "../activity";

export interface Screen {
  time: Playback | null;
  display: Display;
  width: number;
}

// [LAW:no-ambient-temporal-coupling] The daemon can be awaiting Git while a
// visitor changes recipes. Publish a clock reading with its own frame, coalesce
// redraws, and never replace a new session with an old session's answer.
export class Player {
  readonly controls = controls();
  readonly failures = new EventTarget();
  private width = 100;
  private generation = 0;
  private time?: Playback | null;
  private lastSource = "";
  private dirty = false;
  private visible = true;
  private drawing = false;
  private hoverOwner?: BarSurface;

  constructor(
    private guide: Guide,
    private show: (screen: Screen) => void,
    private tell: (message: string, persistent?: boolean) => void,
    private openLink: (url: string) => void = url => window.open(url, "_blank", "noopener"),
  ) {}

  listen() {
    const visibility = () => {
      this.visible = !document.hidden;
      this.guide.showing(this.visible);
      if (this.visible) this.refresh();
    };
    document.addEventListener("visibilitychange", visibility);
    visibility();
    const stop = this.guide.scenario.subscribe((time) => {
      this.time = time;
      this.refresh();
    });
    return () => {
      this.visible = false;
      stop();
      document.removeEventListener("visibilitychange", visibility);
      this.guide.showing(false);
    };
  }

  resize(width: number) {
    this.width = width;
    this.refresh();
  }

  apply(text: string, start?: number | LiveSource) {
    const notices = this.guide.apply(text, start);
    this.generation++;
    this.lastSource = text;
    this.refresh();
    return notices;
  }

  hover(surface: BarSurface, action: string | null) {
    // [LAW:no-ambient-temporal-coupling] A removed bar still owns its
    // last hover until another surface takes over. It can release that
    // hover on unmount, but cannot write to a replacement session.
    const release = action === null && this.hoverOwner === surface;
    if (!release && !surface.current()) return;
    this.hoverOwner = action === null ? undefined : surface;
    if (release && !surface.display.current()) return;
    void this.guide.hover(action)?.catch(error => {
      if (surface.current()) this.failed(error);
    });
  }

  // [LAW:single-enforcer] Picking a segment and following a link are
  // explicit requests. Report a stale target for either. Passive hover
  // updates can expire as the pointer stays still over a changing bar.
  activate(surface: BarSurface, target: NonNullable<Cell["link"]> | (() => void)) {
    if (!surface.current()) return this.tell("The bar changed. Choose the action again.");
    if (typeof target === "function") return target();
    const { url, internal, label } = target;
    if (!internal) {
      if (/^https?:/i.test(url)) this.openLink(url);
      else this.tell(`This demo cannot open ${url}`);
      return;
    }
    // [LAW:no-ambient-temporal-coupling] Clipboard writes need the click's
    // own gesture. An action can wait for permission without holding up a seek,
    // another action or a new recipe. Redraw from the current clock on return.
    const generation = this.generation;
    void this.guide.activate(url).then(
      (refused) => {
        if (refused) this.tell(refused, true);
        if (generation !== this.generation) return;
        // A switch can report a destination failure before its click
        // returns. The old display cannot replace that notice with success.
        if (!refused && surface.current()) this.tell("Activated " + label);
        this.refresh();
      },
      (error) => this.tell("Bar action failed. " + diagnosticMessage(error)),
    );
  }

  failed(error: unknown) {
    this.failures.dispatchEvent(new Event("error"));
    this.tell("Bar update failed. " + diagnosticMessage(error), true);
  }

  refresh() {
    this.dirty = true;
    if (this.drawing) return;
    this.drawing = true;
    queueMicrotask(async () => {
      try {
        while (this.visible && this.dirty && this.time !== undefined) {
          this.dirty = false;
          await this.draw(this.time);
        }
      } finally {
        this.drawing = false;
      }
    });
  }

  private async draw(time: Playback | null) {
    const { width, generation } = this;
    const size = { width, rows: 40 };
    try {
      const display = await this.guide.render(size);
      if (!this.visible || generation !== this.generation || width !== this.width || !display.current()) return;
      this.show({ display, width, time });
      if (this.lastSource && display.source !== this.lastSource)
        this.tell("The preview file changed. Your download includes the saved settings.");
      this.lastSource = display.source;
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
      if (this.visible && generation === this.generation && width === this.width) this.failed(e);
    }
  }
}
