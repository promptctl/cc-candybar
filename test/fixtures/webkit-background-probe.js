/* global window, MessageChannel, MessageEvent */
// Count the renderer's view reads and change notices per session. A test can
// hold the tasks a change posts, so a native state change lands before them.
const work = {
  views: new Map(),
  notices: new Map(),
  empty: new Set(),
  holds: new Map(),
  /** @type {(() => void)[]} */
  held: [],
  holding: false,
  flush() {
    for (const deliver of this.held.splice(0)) deliver();
  },
};
const count = (map, session) => map.set(session, (map.get(session) ?? 0) + 1);
Object.defineProperty(window, "panelWork", { value: work });
const renderer = window.CandybarRenderer;
window.CandybarRenderer = {
  ...renderer,
  windowEngineOf(ports) {
    const changed = (session, leaving) => {
      count(work.notices, session);
      ports.changed(session, leaving);
    };
    const engine = renderer.windowEngineOf({ ...ports, changed });
    Object.assign(work, { changed });
    return {
      ...engine,
      view(session, pointer) {
        const view = engine.view(session, pointer);
        count(work.views, session);
        const hold = work.holds.get(session);
        if (hold !== undefined) return { ...view, nextChangeMs: hold };
        return work.empty.has(session) ? { ...view, rows: [] } : view;
      },
    };
  },
};
const Channel = MessageChannel;
window.MessageChannel = class extends Channel {
  constructor() {
    super();
    const post = this.port2.postMessage.bind(this.port2);
    this.port2.postMessage = (data) => {
      if (work.holding)
        work.held.push(() =>
          this.port1.dispatchEvent(new MessageEvent("message", { data })),
        );
      else post(data);
    };
  }
};
