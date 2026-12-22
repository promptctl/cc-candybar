/** @param {(line: string) => void} send
 *  @param {(text: string, done: () => void) => void} notify */
function echoTerminal(send, notify) {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  return {
    /** @param {string} text */
    receive(text) {
      if (text === "burst" || text.startsWith("report "))
        notify(text, () => {});
      send(decoder.decode(encoder.encode(text)));
    },
  };
}
Object.assign(globalThis, { openTerminal: echoTerminal });
