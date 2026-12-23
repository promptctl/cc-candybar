// Count real link reads while a session has no child. An empty first
// measurement keeps that session subscribed until it has rows to show.
function observeLink(page) {
  const work = {
    views: new Map(),
    empty: new Set(),
    // One press reply can be parked after the renderer answered it, so a
    // switch can happen while the document that pressed still waits.
    /** @type {{ held: boolean, release: (() => void) | undefined } | undefined} */
    press: undefined,
    holdPress() {
      work.press = { held: false, release: undefined };
      return true;
    },
    pressHeld() {
      return work.press?.held === true;
    },
    releasePress() {
      const hold = work.press;
      if (!hold?.release) throw new Error("No press is held");
      work.press = undefined;
      hold.release();
      return true;
    },
    changed(session) {
      page.receiveLink(JSON.stringify([{ session }]));
    },
    // [LAW:behavior-not-structure] Have a local page script exercise both
    // compilers. The native probe only asks for the result.
    async scriptPolicy() {
      const emptyModule = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
      await page.WebAssembly.instantiate(emptyModule);
      try {
        page.eval("1");
        return "WebAssembly and eval";
      } catch (error) {
        if (error instanceof page.EvalError) return "WebAssembly only";
        throw error;
      }
    },
  };
  Object.defineProperty(page, "panelWork", { value: work });
  const link = page.webkit.messageHandlers.toRenderer;
  if (!link) return;
  const send = link.postMessage.bind(link);
  link.postMessage = async (text) => {
    const { kind, session } = JSON.parse(text);
    const hold = work.press;
    if (kind === "press" && hold && !hold.held) {
      const answer = await send(text);
      await new Promise((resolve) => {
        hold.release = () => resolve(undefined);
        hold.held = true;
      });
      return answer;
    }
    if (kind !== "height" && kind !== "view") return send(text);
    work.views.set(session, (work.views.get(session) ?? 0) + 1);
    const result = await send(text);
    return kind === "height" && work.empty.has(session) ? "0" : result;
  };
}
observeLink(globalThis);
