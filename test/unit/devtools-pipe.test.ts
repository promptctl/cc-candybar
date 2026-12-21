import { PassThrough, Writable } from "node:stream";
import { devtoolsPipe, type DevtoolsEvent } from "../../test/helpers/devtools-pipe";

// [LAW:behavior-not-structure] The DevTools Protocol as the Chrome tier's
// runner speaks it over Chrome's pipe: commands answered by id however
// Chrome chunks its messages, events to listeners, and one end of the
// session that fails every command still waiting.

function chrome() {
  // The commands written so far, read as Chrome reads its fd 3.
  const sent: { id: number; method: string }[] = [];
  const commands = new Writable({
    write(chunk: Buffer, _encoding, done) {
      sent.push(JSON.parse(String(chunk).replace(/\0$/, "")));
      done();
    },
  });
  const messages = new PassThrough();
  const say = (...texts: string[]) => messages.write(texts.join(""));
  const frame = (message: object) => JSON.stringify(message) + "\0";
  return { devtools: devtoolsPipe(commands, messages), messages, commands, sent, say, frame };
}

test("answers reach their commands by id, however Chrome chunks them", async () => {
  const { devtools, sent, say, frame } = chrome();
  const first = devtools.send("Target.createTarget", { url: "about:blank" });
  const second = devtools.send("Runtime.enable", {}, "tab");
  const both = frame({ id: 2, result: {} }) + frame({ id: 1, result: { targetId: "t" } });
  say(both.slice(0, 7));
  say(both.slice(7));
  await expect(first).resolves.toEqual({ targetId: "t" });
  await expect(second).resolves.toEqual({});
  expect(sent.map(({ id, method }) => [id, method])).toEqual([[1, "Target.createTarget"], [2, "Runtime.enable"]]);
});

test("an event reaches the listeners, and a refused command fails with Chrome's reason", async () => {
  const { devtools, say, frame } = chrome();
  const events: DevtoolsEvent[] = [];
  devtools.listen((event) => events.push(event));
  const refused = devtools.send("Page.navigate", { url: "x" });
  say(frame({ method: "Page.lifecycleEvent", params: { name: "load" }, sessionId: "tab" }), frame({ id: 1, error: { message: "Invalid URL" } }));
  await expect(refused).rejects.toThrow("Page.navigate: Invalid URL");
  expect(events).toEqual([{ method: "Page.lifecycleEvent", params: { name: "load" }, sessionId: "tab" }]);
});

test("when Chrome closes the pipe, the session ends and every waiting command fails with why", async () => {
  const { devtools, messages } = chrome();
  const waiting = devtools.send("Runtime.evaluate", { expression: "landing", awaitPromise: true });
  messages.end();
  await expect(waiting).rejects.toThrow("Chrome closed its DevTools pipe");
  await expect(devtools.ended).resolves.toThrow("Chrome closed its DevTools pipe");
  await expect(devtools.send("Runtime.enable")).rejects.toThrow("Chrome closed its DevTools pipe");
});

test("a pipe that ends inside a message ends the session with that, not a dropped tail", async () => {
  const { devtools, messages, say } = chrome();
  const waiting = devtools.send("Page.enable");
  say('{"id":1,"res');
  messages.end();
  await expect(waiting).rejects.toThrow("midway through a message");
});

test("when Chrome stops reading the pipe, the session ends with that", async () => {
  const { devtools, commands } = chrome();
  const waiting = devtools.send("Page.enable");
  commands.destroy(Error("EPIPE"));
  await expect(waiting).rejects.toThrow("Chrome stopped reading its DevTools pipe: EPIPE");
  await expect(devtools.ended).resolves.toThrow("EPIPE");
});

test("a message the protocol cannot hold ends the session with what it was", async () => {
  const garbled = chrome();
  const waiting = garbled.devtools.send("Page.enable");
  garbled.say("not json\0");
  await expect(waiting).rejects.toThrow(SyntaxError);

  const stray = chrome();
  const pending = stray.devtools.send("Page.enable");
  stray.say(stray.frame({ id: 9, result: {} }));
  await expect(pending).rejects.toThrow('Chrome answered a command it was not sent: {"id":9');
});

test("the session's user can end it with a reason, as a crashed page does", async () => {
  const { devtools } = chrome();
  const waiting = devtools.send("Runtime.evaluate", { expression: "landing", awaitPromise: true });
  devtools.end(Error("The page crashed"));
  await expect(waiting).rejects.toThrow("The page crashed");
  await expect(devtools.ended).resolves.toThrow("The page crashed");
  await expect(devtools.send("Page.enable")).rejects.toThrow("The page crashed");
});
