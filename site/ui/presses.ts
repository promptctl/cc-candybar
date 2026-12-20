// [LAW:no-ambient-temporal-coupling] Which pointer made an activation is a
// fact of the pointer stream, not of the click: WebKit gives a touch's
// click the mouse's pointer (WebKit bug 282988). A pointer's click follows
// its pointerup, and a right click's menu its pointerdown or its pointerup,
// so an activation belongs to the pointer whose pointerdown or pointerup
// came last, and began where that pointer went down.
export class Presses {
  // The path of each pointer that is down, from where it went down.
  private down = new Map<number, readonly EventTarget[]>();
  // The press of the pointer whose pointerdown or pointerup came last. A
  // pointer that went down before anything watched has no press, and a
  // cancelled one makes no activation.
  private latest: readonly EventTarget[] = [];
  private watchers = 0;

  private readonly pressed = (event: PointerEvent) => {
    this.latest = event.composedPath();
    this.down.set(event.pointerId, this.latest);
  };
  private readonly lifted = (event: PointerEvent) => {
    this.latest = this.down.get(event.pointerId) ?? [];
    this.down.delete(event.pointerId);
  };
  private readonly cancelled = (event: PointerEvent) => {
    this.latest = [];
    this.down.delete(event.pointerId);
  };

  // [LAW:single-enforcer] One set of capture listeners however many
  // surfaces watch, so each pointer event is read once, before any control
  // or replacement can see it.
  watch(document: Document) {
    if (this.watchers++ === 0) {
      document.addEventListener("pointerdown", this.pressed, true);
      document.addEventListener("pointerup", this.lifted, true);
      document.addEventListener("pointercancel", this.cancelled, true);
    }
    return () => {
      if (--this.watchers > 0) return;
      document.removeEventListener("pointerdown", this.pressed, true);
      document.removeEventListener("pointerup", this.lifted, true);
      document.removeEventListener("pointercancel", this.cancelled, true);
      this.down.clear();
      this.latest = [];
    };
  }

  // Whether the pointer that made the latest activation went down inside
  // this control.
  began(control: Element) {
    return this.latest.includes(control);
  }
}
