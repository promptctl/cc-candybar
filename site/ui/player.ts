import type { BarSurface } from "./controls";
import { diagnosticMessage } from "../../src/utils/describe-value";
import type { Cell, Display, Guide, InspectionFrame, Playback } from "../guide-api";
import { snapshot } from "./snapshot";
import type { LiveSource } from "../activity";
import { Presses } from "./presses";
import type { Hover } from "../../src/click/gesture";

// The click, middle click or context menu that asks for an activation, as
// the control that received it saw it.
export type Activation = { currentTarget: Element; nativeEvent: MouseEvent };

// [LAW:single-enforcer] Whether a pointer made an activation; which
// pointer is the pointer stream's to say. A pointer's click or middle
// click counts its clicks, while Enter, assistive technology and click()
// leave the count at 0, whatever pointerId an engine labels the click with.
// A context menu counts nothing. The bar's button map has already dropped
// a keyboard's or long press's menu (button -1), so a Pointer Event menu
// here is a pointer's, and a plain MouseEvent engine's menu cannot be told
// from the menu key's and passes unchecked.
const byPointer = (event: MouseEvent) =>
  event.type === "contextmenu" ? event instanceof PointerEvent : event.detail > 0;

export interface Screen {
  time: Playback | null;
  display: Display;
  width: number;
}

// [LAW:no-ambient-temporal-coupling] The daemon can be awaiting Git while a
// visitor changes recipes. Publish a clock reading with its own frame, coalesce
// redraws, and never replace a new session with an old session's answer.
export class Player {
  readonly presented = snapshot<{ display: Display; frame: InspectionFrame } | undefined>(undefined);
  readonly failures = new EventTarget();
  private width = 100;
  private generation = 0;
  private time?: Playback | null;
  private lastSource = "";
  private dirty = false;
  private visible = true;
  private drawing = false;
  private hoverOwner?: BarSurface;
  private presses = new Presses();

  constructor(
    private guide: Guide,
    private show: (screen: Screen) => void,
    private tell: (message: string, persistent?: boolean) => void,
    private openLink: (url: string) => void = url => window.open(url, "_blank", "noopener"),
  ) {}

  // [LAW:no-ambient-temporal-coupling] The pointer stream this Player's
  // activations are judged by, watched for as long as it is on the page.
  // listen() starts it, and a host that draws the session itself starts
  // only this.
  watchPointers() {
    const stop = this.presses.watch(document);
    // The release may happen in another window.
    const reset = () => this.presses.reset();
    window.addEventListener("blur", reset);
    return () => {
      window.removeEventListener("blur", reset);
      stop();
    };
  }

  // The Player's lifetime on the page: its pointers, visibility, and the
  // scenario.
  listen() {
    const unwatch = this.watchPointers();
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
      unwatch();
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

  leaveControl(pointerId: number) {
    this.presses.leave(pointerId);
  }

  holding(button: HTMLButtonElement) {
    return this.presses.holding(button);
  }

  hover(surface: BarSurface, pointer: Hover) {
    // [LAW:no-ambient-temporal-coupling] A removed bar still owns its
    // last hover until another surface takes over. It can release that
    // hover on unmount, but cannot write to a replacement session.
    const empty = pointer.hover === null && !pointer.mouseDown;
    const release = empty && this.hoverOwner === surface;
    if (!release && !surface.current()) return;
    this.hoverOwner = empty ? undefined : surface;
    if (release && !surface.display.current()) return;
    void this.guide.hover(pointer)?.catch(error => {
      if (surface.current()) this.failed(error);
    });
  }

  // [LAW:single-enforcer] Picking a segment and following a link are
  // explicit requests. Report a stale target for either: a drawing that is
  // no longer current, or a control that took the place of the one its
  // pointer went down on (Stop → Undo). A touch's click lands on whatever
  // is under the finger at release, and a long press's menu on whatever is
  // under it when the menu opens. Passive hover updates can expire as the
  // pointer stays still over a changing bar.
  activate(surface: BarSurface, target: NonNullable<Cell["link"]> | (() => void), request: Activation) {
    if (!surface.current() || !this.pressedOn(request))
      return this.tell("The bar changed. Choose the action again.");
    if (typeof target === "function") return target();
    this.follow(surface, target);
  }

  // The panel resolves presses on the visible view. The terminal overlay
  // resolves clicks on its committed cells. Both deliver a published link.
  follow(surface: BarSurface, target: NonNullable<Cell["link"]>) {
    if (!surface.current()) return this.tell("The bar changed. Choose the action again.");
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

  // [LAW:locality-or-seam] A press inside the control finds a replacement
  // because the bar keys each action button by its binding, so ↶ Undo never
  // reuses ■ Stop's element.
  private pressedOn({ currentTarget, nativeEvent }: Activation) {
    // [LAW:dataflow-not-control-flow] exception: an activation no pointer
    // made has no press to answer, and only the event's conventions say so.
    return !byPointer(nativeEvent) || this.presses.began(currentTarget);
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
