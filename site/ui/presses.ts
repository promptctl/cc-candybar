// Which pointer made an activation is a fact of the pointer stream, not of
// the click: WebKit gives a touch's click the mouse's pointer (WebKit bug
// 282988). Only a primary pointer makes a click. A pointer's click follows
// its pointerup, and a right click's menu its pointerdown or its pointerup,
// so an activation belongs to the primary pointer whose pointerdown or
// pointerup came last, and began where that pointer went down.
// [LAW:no-ambient-temporal-coupling] exception: the stream names no
// activation, so attribution rests on that order. Another primary
// pointer's pointerdown or pointerup landing between a pointerup and its
// click takes the click.
type Press = { pointerId: number; path: readonly EventTarget[] };

// The fields of a pointer event the order of presses depends on.
interface PointerEventFields {
  readonly pointerId: number;
  readonly isPrimary: boolean;
  composedPath(): readonly EventTarget[];
}
type PointerListener = (event: PointerEventFields) => void;

// The document, as far as watching its pointers goes.
export interface PointerStream {
  addEventListener(
    type: "pointerdown" | "pointerup" | "pointercancel",
    listener: PointerListener,
    options: { capture: boolean; signal: AbortSignal },
  ): void;
}

// [LAW:single-enforcer] The one place a pointer that is not primary is
// left out.
const primary = (listener: PointerListener): PointerListener => (event) => {
  if (event.isPrimary) listener(event);
};

export class Presses {
  // The path of each pointer that is down, from where it went down, so a
  // control that replaced it is never in it.
  private down = new Map<number, { path: readonly EventTarget[]; held: boolean }>();
  // A pointer that went down before the watch began has no path, so its
  // activation is refused. A cancelled pointer makes no activation.
  private latest?: Press;
  private watching = AbortSignal.abort();

  private readonly pressed = primary((event) => {
    const path = event.composedPath();
    this.down.set(event.pointerId, { path, held: true });
    this.latest = { pointerId: event.pointerId, path };
  });
  private readonly lifted = primary((event) => {
    this.latest = { pointerId: event.pointerId, path: this.down.get(event.pointerId)?.path ?? [] };
    this.down.delete(event.pointerId);
  });
  private readonly cancelled = primary((event) => {
    this.down.delete(event.pointerId);
    if (this.latest?.pointerId === event.pointerId) this.latest = undefined;
  });

  reset() {
    this.down.clear();
    this.latest = undefined;
  }

  // [LAW:one-source-of-truth] Exiting the control ends its pressed
  // appearance. Its path still attributes a click following the lift.
  leave(pointerId: number) {
    const press = this.down.get(pointerId);
    if (press) press.held = false;
  }

  holding(control: EventTarget) {
    for (const { path, held } of this.down.values()) if (held && path.includes(control)) return true;
    return false;
  }

  // [LAW:single-enforcer] One watch for the Player's lifetime, however many
  // surfaces it mounts, reading each pointer event in the capture phase,
  // before any control or replacement can see it. Ending it is idempotent
  // and ends only its own watch.
  watch(stream: PointerStream) {
    if (!this.watching.aborted) throw Error("The pointer stream is already watched.");
    const watch = new AbortController();
    this.watching = watch.signal;
    this.reset();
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
    if (this.watching.aborted) throw Error("No pointer watch: the player is not listening.");
    return this.latest?.path.includes(control) ?? false;
  }
}
