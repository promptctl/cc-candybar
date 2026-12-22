/** @param {(line: string) => void} send
 *  @param {(text: string, done: () => void) => void} notify */
function echoTerminal(send, notify) {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  return {
    /** @param {string} text */
    receive(text) {
      const echo = () => send(decoder.decode(encoder.encode(text)));
      if (text === "burst" || text.startsWith("report ")) notify(text, echo);
      else echo();
    },
  };
}
Object.assign(globalThis, { openTerminal: echoTerminal });
