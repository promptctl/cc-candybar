import { controls, type BarSurface } from "./controls";
import { diagnosticMessage } from "../../src/utils/describe-value";
import type { Cell, Display, Guide, Playback } from "../guide-api";
import type { LiveSource } from "../activity";

// The click, middle click or context menu that asks for an activation, as
// the control that received it saw it.
export type Activation = { currentTarget: Element; nativeEvent: MouseEvent };
// A pointer going down on a control, as that control received it.
export type Press = { currentTarget: Element; pointerId: number; isPrimary: boolean };

// [LAW:parse-dont-validate] Which pointer made an activation: its id, a
// pointer the engine leaves unnamed, or none. Pointer Events name the
// pointer, and give a keyboard, assistive technology or click() the id -1.
// An engine that sends a plain MouseEvent names none: a click with a count
// came from a pointer, and a key or that engine's context menu did not.
function pointerOf(event: MouseEvent): number | "unnamed" | null {
  if (event instanceof PointerEvent) return event.pointerId === -1 ? null : event.pointerId;
  return event.detail > 0 ? "unnamed" : null;
}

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
  // The control each pointer of the current gesture went down on.
  private presses = new Map<number, Element>();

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

  // [LAW:no-ambient-temporal-coupling] Each control records its own press
  // here, so a bar replaced while a pointer is down cannot drop it. A
  // primary press begins a new gesture, which ends every earlier press.
  readonly pressed = ({ currentTarget, pointerId, isPrimary }: Press) => {
    if (isPrimary) this.presses.clear();
    this.presses.set(pointerId, currentTarget);
  };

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

  // Only a pointer's activation has a press to match: the control that
  // pointer went down on.
  private pressedOn({ currentTarget, nativeEvent }: Activation) {
    const pointer = pointerOf(nativeEvent);
    if (pointer === null) return true;
    if (pointer === "unnamed") return [...this.presses.values()].includes(currentTarget);
    return this.presses.get(pointer) === currentTarget;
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
