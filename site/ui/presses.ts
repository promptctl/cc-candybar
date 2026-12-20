// [LAW:no-ambient-temporal-coupling] Which pointer made an activation is a
// fact of the pointer stream, not of the click: WebKit gives a touch's
// click the mouse's pointer (WebKit bug 282988). A pointer's click follows
// its pointerup, and a right click's menu its pointerdown or its pointerup,
// so an activation belongs to the primary pointer whose pointerdown or
// pointerup came last, and began where that pointer went down. Only a
// primary pointer makes a click.
type Press = { pointerId: number; path: readonly EventTarget[] };

// The fields of a pointer event the order of presses depends on.
interface PointerEventFields {
  readonly pointerId: number;
  readonly isPrimary: boolean;
  composedPath(): readonly EventTarget[];
}

// The document, as far as watching its pointers goes.
export interface PointerStream {
  addEventListener(
    type: "pointerdown" | "pointerup" | "pointercancel",
    listener: (event: PointerEventFields) => void,
    options: { capture: boolean; signal: AbortSignal },
  ): void;
}

const ended = () => {
  const watch = new AbortController();
  watch.abort();
  return watch;
};

export class Presses {
  // The path of each pointer that is down, from where it went down, so a
  // control that replaced it is never in it.
  private down = new Map<number, readonly EventTarget[]>();
  // A pointer that went down before the watch began has no path, so its
  // activation is refused. A cancelled pointer makes no activation.
  private latest?: Press;
  private watching = ended();

  private readonly pressed = (event: PointerEventFields) => {
    const path = event.composedPath();
    this.down.set(event.pointerId, path);
    if (event.isPrimary) this.latest = { pointerId: event.pointerId, path };
  };
  private readonly lifted = (event: PointerEventFields) => {
    const path = this.down.get(event.pointerId) ?? [];
    this.down.delete(event.pointerId);
    if (event.isPrimary) this.latest = { pointerId: event.pointerId, path };
  };
  private readonly cancelled = (event: PointerEventFields) => {
    this.down.delete(event.pointerId);
    if (this.latest?.pointerId === event.pointerId) this.latest = undefined;
  };

  // [LAW:single-enforcer] One watch for the Player's lifetime, however many
  // surfaces it mounts, reading each pointer event in the capture phase,
  // before any control or replacement can see it. Ending it is idempotent
  // and ends only its own watch.
  watch(stream: PointerStream) {
    if (!this.watching.signal.aborted) throw Error("The pointer stream is already watched.");
    const watch = (this.watching = new AbortController());
    this.down.clear();
    this.latest = undefined;
    const options = { capture: true, signal: watch.signal };
    stream.addEventListener("pointerdown", this.pressed, options);
    stream.addEventListener("pointerup", this.lifted, options);
    stream.addEventListener("pointercancel", this.cancelled, options);
    return () => watch.abort();
  }

  // Whether the pointer that made the latest activation went down inside
  // this control. [LAW:no-silent-failure] Unwatched, no press was seen, so
  // there is nothing to answer with.
  began(control: EventTarget) {
    if (this.watching.signal.aborted) throw Error("No pointer watch: the player is not listening.");
    return this.latest?.path.includes(control) ?? false;
  }
}
