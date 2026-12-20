// [LAW:one-source-of-truth] The names the Chrome tier's runner
// (test/helpers/chrome-replay.ts) and the page it drives agree on. This
// module touches no DOM, so the runner's Node build imports it as it is.

// The global a page sets to the promise of its run. The runner awaits it
// once the page has loaded, and its value is what the page reports.
export const LANDING = "chromeTierLanding";

// The binding through which a page asks the runner to send a DevTools
// command on its behalf, such as the browser's own trusted input.
export const BINDING = "chromeTierCommand";

// The global the runner calls back with a command's answer.
export const ANSWER = "chromeTierAnswer";

export type Command = { id: number; method: string; params: object };

// The arguments of the runner's call to ANSWER: the command's id, then
// Chrome's refusal or null, then the command's result.
export type Answer = [id: number, error: string | null, result: unknown];
