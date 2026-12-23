// The WebKit renderer's control channel as its owner sees it: a panel the
// peer reports reaches the owner's panel ports, and only for a panel the
// channel attached. The peer is a fake launch; nothing needs macOS but the
// platform gate, which a non-darwin host meets as a failed launch.

import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import {
  webkitChannel,
  type PanelPorts,
} from "../../src/daemon/webkit-channel";
import type { ChannelOpts, LaunchResult } from "../../src/proc/launcher";
import type {
  DisplayObservation,
  PanelGeometry,
} from "../../src/bar-window/panel-protocol";
import type { KeyboardAt } from "../../src/bar-window/availability";
import { processRenderer } from "../../src/daemon/renderer-process";
import { DEFAULT_RENDERER_NAME } from "../../src/daemon/foundations/renderer-name";
import { heldClock } from "../helpers/held-clock";
import { eventually } from "../helpers/test-end";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { byteCountOf } from "../../src/daemon/foundations/memory-limit";

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wk-test-"));
  fs.mkdirSync(path.join(root, "bin"));
  fs.writeFileSync(path.join(root, "bin", "cc-candybar-window"), "");
  fs.mkdirSync(path.join(root, "dist"));
  const launched = Promise.withResolvers<ChannelOpts>();
  const written: string[] = [];
  const ended = Promise.withResolvers<LaunchResult>();
  const geometry: PanelGeometry[] = [];
  const activations: (() => boolean)[] = [];
  const keyboard: KeyboardAt[] = [];
  const observed: DisplayObservation[] = [];
  const unobserved: Parameters<PanelPorts["unobserved"]>[0][] = [];
  let cleared = 0;
  // What a reset does beyond the channel, as the host's ports can: move the
  // display at once, say.
  const hooks = { reset: (_session: string) => {} };
  const panel: PanelPorts = {
    keyboard: (at) => keyboard.push(at),
    observed: (event) => observed.push(event),
    unobserved: (clients) => unobserved.push(clients),
    cleared: () => cleared++,
    reset: (session) => hooks.reset(session),
    geometry: (event) => geometry.push(event),
    input: (event, current) => {
      if (event.kind === "panelActivate") activations.push(current);
    },
  };
  const channel = webkitChannel({
    clock: { after: () => () => {} },
    launcher: {
      launchChannel: (opts) => {
        launched.resolve(opts);
        return {
          pid: 1,
          write: (text) => written.push(text),
          end: () => {},
          ended: ended.promise,
        };
      },
    },
    entry: path.join(root, "dist", "index.js"),
    cwd: root,
    signal: new AbortController().signal,
    heard: { stdout: () => {}, stderr: () => {} },
    observed: () => {},
    panel,
  });
  return {
    root,
    channel,
    launched: launched.promise,
    written,
    ended,
    geometry,
    activations,
    keyboard,
    observed,
    unobserved,
    hooks,
    cleared: () => cleared,
  };
}

const line = (value: object) => JSON.stringify(value) + "\n";

(process.platform === "darwin" ? test : test.skip)(
  "each attachment owns its first height and click sequence, even for the same session",
  async () => {
    const f = fixture();
    try {
      f.channel.panels(["s1"]);
      const opts = await f.launched;
      const generation = String(opts.args?.at(-1));
      opts.heard.stdout(line({ kind: "engineReady", generation }));
      const latest = () =>
        JSON.parse(f.written.at(-1)!) as { attachment: string };
      const source = {
        generation,
        session: "s1",
        attachment: latest().attachment,
      };
      const send = (attachment: string, from = generation) => {
        const panel = { ...source, generation: from, attachment };
        opts.heard.stdout(line({ kind: "contentHeight", ...panel, rows: 3 }));
        opts.heard.stdout(
          line({
            kind: "panelActivate",
            ...panel,
            revision: 1,
            sequence: 1,
            target: "menu",
          }),
        );
      };
      send("stale");
      // A height and a press the helper's previous generation held until
      // after its restart name the live attachment, and still act on nothing.
      send(source.attachment, "previous");
      send(source.attachment);
      send(source.attachment);
      expect(f.activations.map((current) => current())).toEqual([true]);
      f.channel.panels([]);
      f.channel.panels(["s1"]);
      const replacement = latest().attachment;
      send(source.attachment);
      send(replacement);
      expect(f.geometry).toEqual([
        { kind: "contentHeight", ...source, rows: 3 },
        { kind: "contentHeight", ...source, attachment: replacement, rows: 3 },
      ]);
      expect(f.activations.map((current) => current())).toEqual([false, true]);
    } finally {
      f.channel.end();
      f.ended.resolve({
        ok: true,
        stdout: "",
        stderr: "",
        exitCode: 0,
      });
      await f.channel.ended;
      fs.rmSync(f.root, { recursive: true, force: true });
    }
  },
);

(process.platform === "darwin" ? test : test.skip)(
  "the helper watches the clients asked before it was ready, and its report ends with it",
  async () => {
    const f = fixture();
    const client = { pid: 20, tty: "/dev/ttys2" };
    try {
      f.channel.watchKeyboard([client]);
      const opts = await f.launched;
      const generation = String(opts.args?.at(-1));
      expect(f.written).toEqual([]);
      opts.heard.stdout(line({ kind: "engineReady", generation }));
      expect(f.written.map((text) => JSON.parse(text))).toEqual([
        { kind: "watchKeyboard", generation, clients: [client] },
      ]);
      opts.heard.stdout(
        line({ kind: "keyboardAt", generation, clients: [client], why: "" }),
      );
      opts.heard.stdout(
        line({
          kind: "keyboardAt",
          generation,
          clients: [],
          why: "Keyboard focus is in Safari",
        }),
      );
      opts.heard.stdout(
        line({ kind: "keyboardAt", generation, clients: [client], why: "" }),
      );
      expect(f.keyboard).toEqual([
        { kind: "at", clients: [client] },
        { kind: "none", why: "Keyboard focus is in Safari" },
        { kind: "at", clients: [client] },
      ]);
    } finally {
      f.channel.end();
      f.ended.resolve({ ok: true, stdout: "", stderr: "", exitCode: 0 });
      await f.channel.ended;
      fs.rmSync(f.root, { recursive: true, force: true });
    }
    expect(f.keyboard.at(-1)).toEqual({
      kind: "none",
      why: "The window helper watching the keyboard stopped",
    });
  },
);

(process.platform === "darwin" ? test : test.skip)(
  "the display watches the clients asked before it was ready, and hears only of them until it stops watching",
  async () => {
    const f = fixture();
    const client = { pid: 20, tty: "/dev/ttys2" };
    const other = { pid: 30, tty: "/dev/ttys3" };
    const seen = (generation: string, viewer: typeof client) => ({
      kind: "displayAvailability",
      generation,
      availability: { ...viewer, state: "visible", columns: 90, rows: 30 },
    });
    try {
      f.channel.observe([{ ...client, statusline: "screen" }]);
      const opts = await f.launched;
      const generation = String(opts.args?.at(-1));
      expect(f.written).toEqual([]);
      opts.heard.stdout(line({ kind: "engineReady", generation }));
      expect(f.written.map((text) => JSON.parse(text))).toEqual([
        {
          kind: "displayClients",
          generation,
          clients: [{ ...client, statusline: "screen" }],
        },
      ]);
      opts.heard.stdout(line(seen(generation, client)));
      // A report of a client the display does not watch is a stale one.
      opts.heard.stdout(line(seen(generation, other)));
      expect(f.observed).toEqual([seen(generation, client)]);
      f.channel.observe([]);
      expect(f.unobserved).toEqual([[{ ...client, statusline: "screen" }]]);
      opts.heard.stdout(line(seen(generation, client)));
      expect(f.observed).toHaveLength(1);
    } finally {
      f.channel.end();
      f.ended.resolve({ ok: true, stdout: "", stderr: "", exitCode: 0 });
      await f.channel.ended;
      fs.rmSync(f.root, { recursive: true, force: true });
    }
  },
);

(process.platform === "darwin" ? test : test.skip)(
  "the window says it is clear once its last attachment has closed, or at once when it shows nothing",
  async () => {
    const f = fixture();
    try {
      f.channel.panels(["s1"]);
      const opts = await f.launched;
      const generation = String(opts.args?.at(-1));
      opts.heard.stdout(line({ kind: "engineReady", generation }));
      const { session, attachment } = f.written
        .map((text) => JSON.parse(text))
        .find((message) => message.kind === "attachPanel");
      const attach = { session, attachment };
      expect(f.cleared()).toBe(0);
      // The detach is sent; the window is not clear until the helper says
      // the attachment closed.
      f.channel.panels([]);
      expect(f.cleared()).toBe(0);
      opts.heard.stdout(
        line({ kind: "panelDetached", generation, ...attach }),
      );
      expect(f.cleared()).toBe(1);
      // Asked again to show nothing, a window that shows nothing says so.
      f.channel.panels([]);
      expect(f.cleared()).toBe(2);
      // A helper that ends with an attachment open leaves no window.
      f.channel.panels(["s1"]);
    } finally {
      f.channel.end();
      f.ended.resolve({ ok: true, stdout: "", stderr: "", exitCode: 0 });
      await f.channel.ended;
      fs.rmSync(f.root, { recursive: true, force: true });
    }
    expect(f.cleared()).toBe(3);
  },
);

(process.platform === "darwin" ? test : test.skip)(
  "a lost panel keeps its window from being clear until the helper says it closed, even when its reset moves the display at once",
  async () => {
    const f = fixture();
    try {
      f.channel.panels(["s1"]);
      const opts = await f.launched;
      const generation = String(opts.args?.at(-1));
      opts.heard.stdout(line({ kind: "engineReady", generation }));
      const { session, attachment } = f.written
        .map((text) => JSON.parse(text))
        .find((message) => message.kind === "attachPanel");
      // The reset ends the switch that held the panel, and the display moves
      // away before the channel's handler returns.
      f.hooks.reset = () => f.channel.panels([]);
      opts.heard.stdout(
        line({ kind: "panelLost", generation, session, attachment, reason: "gone" }),
      );
      expect(f.cleared()).toBe(0);
      opts.heard.stdout(
        line({ kind: "panelDetached", generation, session, attachment }),
      );
      expect(f.cleared()).toBe(1);
    } finally {
      f.channel.end();
      f.ended.resolve({ ok: true, stdout: "", stderr: "", exitCode: 0 });
      await f.channel.ended;
      fs.rmSync(f.root, { recursive: true, force: true });
    }
  },
);

(process.platform === "darwin" ? test : test.skip)(
  "a closing window whose helper still draws a panel is not clear until the helper ends",
  async () => {
    const f = fixture();
    try {
      f.channel.panels(["s1"]);
      const opts = await f.launched;
      const generation = String(opts.args?.at(-1));
      opts.heard.stdout(line({ kind: "engineReady", generation }));
      // The channel closes with s1's attachment open: the attachment ends,
      // but its panel is on screen until the helper exits.
      f.channel.end();
      f.channel.panels([]);
      expect(f.cleared()).toBe(0);
      f.ended.resolve({ ok: true, stdout: "", stderr: "", exitCode: 0 });
      await f.channel.ended;
      expect(f.cleared()).toBe(1);
    } finally {
      fs.rmSync(f.root, { recursive: true, force: true });
    }
  },
);

(process.platform === "darwin" ? test : test.skip)(
  "a helper that exited by itself attaches nothing, and its window is clear",
  async () => {
    const f = fixture();
    try {
      f.channel.panels(["s1"]);
      const opts = await f.launched;
      const generation = String(opts.args?.at(-1));
      opts.heard.stdout(line({ kind: "engineReady", generation }));
      f.ended.resolve({ ok: true, stdout: "", stderr: "", exitCode: 0 });
      await f.channel.ended;
      expect(f.cleared()).toBe(1);
      const sent = f.written.length;
      f.channel.panels(["s2"]);
      expect(f.written).toHaveLength(sent);
      f.channel.panels([]);
      expect(f.cleared()).toBe(2);
    } finally {
      fs.rmSync(f.root, { recursive: true, force: true });
    }
  },
);

(process.platform === "darwin" ? test : test.skip)(
  "a stop while the launched helper connects leaves its socket open until exit",
  async () => {
    const f = fixture();
    f.channel.write("boot\n");
    const opts = await f.launched;
    f.channel.end();
    const socket = net.connect(String(opts.args?.at(-2)));
    try {
      // The queued boot crosses only after the host has accepted the socket.
      let received = "";
      for await (const bytes of socket) {
        received += String(bytes);
        if (received.includes("\n")) break;
      }
      expect(received).toBe("boot\n");
    } finally {
      socket.destroy();
      f.ended.resolve({ ok: true, stdout: "", stderr: "", exitCode: 0 });
      await f.channel.ended;
      fs.rmSync(f.root, { recursive: true, force: true });
    }
  },
);

(process.platform === "darwin" ? test : test.skip).each([
  { stop: true, reason: "Renderer control closed", ok: true },
  { stop: false, reason: "Renderer control closed", ok: false },
  { stop: true, reason: "Renderer socket closed", ok: false },
  { stop: true, reason: null, ok: false },
])(
  "older helper exit 1 after stop=$stop and $reason resolves with ok=$ok",
  async ({ stop, reason, ok }) => {
    const f = fixture();
    try {
      const opts = await f.launched;
      if (stop) f.channel.end();
      f.ended.resolve({
        ok: false,
        reason: "non-zero",
        exitCode: 1,
        signal: null,
        stdout: "",
        stderr: "",
      });
      // A process result can arrive before the last bytes of stdout.
      await f.ended.promise;
      if (reason) opts.heard.stdout(line({ kind: "unavailable", reason }));
      opts.heard.stdoutClosed?.();
      expect((await f.channel.ended).ok).toBe(ok);
    } finally {
      fs.rmSync(f.root, { recursive: true, force: true });
    }
  },
);

(process.platform === "darwin" ? test.skip : test)(
  "off macOS the channel ends as a failed launch",
  async () => {
    const f = fixture();
    const result = await f.channel.ended;
    expect(result.ok).toBe(false);
    fs.rmSync(f.root, { recursive: true, force: true });
  },
);

// Off macOS the helper needs a GUI session, and on it this entry has no
// helper beside it: either way the channel fails as it opens.
test("a WebKit engine whose helper cannot open goes down saying why", async () => {
  const logs: string[] = [];
  const link = processRenderer({
    log: (_level, message) => void logs.push(message),
    clock: heldClock(new Date(0)),
    start: async () => {},
    ended: () => {},
    wrote: () => {},
    launcher: {
      launchChannel: () => {
        throw new Error("a helper that cannot open is never launched");
      },
    },
    node: [process.execPath],
    entry: path.join(os.tmpdir(), "no-such-install", "dist", "index.mjs"),
    cwd: os.tmpdir(),
    heapCapMb: 512,
    engine: "webkit",
    panel: {
      keyboard: () => {},
      observed: () => {},
      unobserved: () => {},
      cleared: () => {},
      reset: () => {},
      geometry: () => {},
      input: () => {},
    },
    name: DEFAULT_RENDERER_NAME,
    boot: () => ({
      settingsTransactions: true,
      settingsReels: true,
      locations: {
        home: "/home",
        configHome: "/config",
        dataHome: "/data",
        dataDirs: [],
      },
      region: SAMPLE_REGION,
      memoryLimitBytes: byteCountOf(1),
    }),
  });
  link.arm();
  const why = /requires a macOS GUI session|Missing cc-candybar-window/;
  await eventually(() => {
    const state = link.process();
    return state.kind === "not-running" && why.test(state.why);
  }, "the engine down with its helper's reason");
  link.suspend();
});
