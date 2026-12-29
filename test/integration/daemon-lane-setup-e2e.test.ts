import { noTmuxReads } from "../helpers/tmux-reads";
import { watchClock } from "../helpers/watch-clock";
import { decodeAnsi } from "@promptctl/rich-js";
import { textOf, type Frame } from "../../src/render/frame";
import {
  mkdirSync,
  mkdtempSync,
  existsSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { HANDOFF_BUTTON } from "../../src/renderer/lane-handoff";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import path from "node:path";
import { sessionsDir } from "../../src/daemon/paths";
import { SESSION_FILES } from "../../src/daemon/foundations/session-files";
import { hostOf } from "../../scripts/lib/host";

import { effectsUrl, VERB_SET_STATE } from "../../src/click/wire";
import {
  EDIT_MODE_ARRANGE,
  EDIT_MODE_KEY,
} from "../../src/config/loader/edit-mode";
import { SETTINGS_ANCHOR, SETTINGS_OPEN } from "../../src/config/door";
import { linksOf } from "../../src/click/read";
import {
  RENDERERS,
  RENDERER_SETTING,
  type Renderer,
} from "../../src/config/lanes";
import { sendDaemonRequest } from "../helpers/daemon-request";
import {
  PROTOCOL_VERSION,
  parseResponse,
} from "../../src/daemon/foundations/protocol";
import {
  click,
  render,
  drawnLink,
  landedLog,
  urlWriting,
  type ReportedHints,
} from "../helpers/daemon-e2e";
import { renderLines } from "../helpers/logged-lines";
import { logLines } from "../../scripts/lib/daemon/log";
import { startDaemon, type InWorkerDaemon } from "../helpers/in-worker-daemon";
import { prepareIsolatedDaemonEnv } from "../helpers/spawn-isolated-daemon";
import { writeAtomic } from "../../src/utils/atomic-write";
import { valueOf } from "../../src/utils/logfmt";
import { eventually, testChanges } from "../helpers/test-end";
import { rendererPlan, sessionConfigFileOn } from "../../src/renderer-cli";

jest.setTimeout(30_000);

// Every lane off: each test's own clicks switch them.
const CONFIG = `{ globals: { renderer: 'native' }, segments: { mark: { template: 'a lane mark' } }, root: { h: ['mark'] } }`;

describe("tmux panes follow effective display settings", () => {
  let env: NodeJS.ProcessEnv;
  let projectDir: string;
  let daemon: InWorkerDaemon;

  // Each server independently owns a terminal, the process record of the
  // Claude session there and any physical drawing pane. A packet can name
  // that source without belonging to its recorded session.
  interface Fixture {
    readonly socket: string;
    readonly serverPid: number;
    readonly root: number;
    agent: number;
    session: string;
    instance: string | null;
    opened: number;
    text?: string;
    placement?: boolean;
    view?: "hidden" | "closed";
    fail: boolean;
    snapshot?: (raw: string, through: number) => void;
  }
  const placements = testChanges();
  const servers = new Map<string, Fixture>();
  function server(name: string): Fixture {
    const socket = `/tmp/lane-e2e-${name}`;
    let found = servers.get(socket);
    if (!found) {
      const id = 1000 + servers.size * 4;
      found = {
        socket,
        serverPid: id,
        root: id + 1,
        agent: id + 1,
        session: name,
        instance: null,
        opened: 0,
        fail: false,
      };
      servers.set(socket, found);
    }
    return found;
  }
  function publish(s: Fixture): void {
    const shown = s.view === "hidden" ? 0 : 1;
    const rows = [`B ${s.serverPid}`];
    if (s.view !== "closed")
      rows.push(`P %7 $0 ${shown} 0 1 1 ${s.root} /dev/pts/${s.root}`);
    if (s.instance)
      rows.push(
        `P %9 $0 ${shown} 0 0 1 ${s.root + 1} /dev/pts/${s.root + 1}`,
      );
    placements.notify();
    s.snapshot?.([...rows, "C $0 terminal", "C $9 no-output", `E ${s.serverPid}`].join("\t"), 0);
  }
  function enroll(s: Fixture, instance: string): void {
    let leave: () => void = () => {};
    leave = daemon.daemon.enroll(
      {
        socket: s.socket,
        source: "%7",
        drawing: "%9",
        serverPid: s.serverPid,
        followerPid: s.root + 1,
        instance,
      },
      {
        update: (placement, frame, done) => {
          s.placement = placement.shown;
          if (frame) {
            const message = parseResponse(JSON.parse(frame));
            if (message.ok && "output" in message)
              s.text = decodeAnsi(message.output).plain;
          }
          done?.(true);
          placements.notify();
        },
        refused: () =>
          queueMicrotask(() => {
            leave();
            if (s.instance === instance) {
              s.instance = null;
              publish(s);
            }
          }),
        disconnect: () => queueMicrotask(() => leave()),
      },
    );
  }
  const poll = watchClock();
  beforeAll(async () => {
    const prepared = prepareIsolatedDaemonEnv("cc-candybar-lane-e2e");
    projectDir = mkdtempSync(path.join(os.tmpdir(), "cc-candybar-lane-e2e-"));
    writeFileSync(path.join(projectDir, "lanes.json5"), CONFIG);
    env = prepared.env;
    daemon = startDaemon(env, {
      watchClock: poll,
      tmuxObserver: () => ({
      ...noTmuxReads,
        observe(socket, _format, events) {
          const s = servers.get(socket)!;
          s.snapshot = events.snapshot;
          queueMicrotask(() => publish(s));
          return {
            // No read comes sooner than this server's own publishing, so
            // nothing here can pass by leaning on an early one.
            readEarly: () => 1,
            close() {
              if (s.snapshot === events.snapshot) delete s.snapshot;
            },
          };
        },
      }),
      tmuxSourceEdges: () => ({
        async inspect(pane, claims) {
          const s = [...servers.values()].find((s) => s.root === pane.pid)!;
          const confirmed = claims.some(
            (c) => c.sid === s.session && c.pid === s.agent,
          );
          return confirmed
            ? {
                kind: "confirmed",
                sid: sessionIdOf(s.session),
                pid: s.agent,
                through: s.root,
              }
            : {
                kind: "unknown",
                reason: "fixture pane holds another session",
              };
        },
      }),
      barPaneEdge: () => ({
        async find(source) {
          const instance = servers.get(source.socket)!.instance;
          return instance ? { drawing: "%9", instance } : null;
        },
        async open(source, _host, instance) {
          const s = servers.get(source.socket)!;
          if (s.fail) {
            s.fail = false;
            throw new Error("temporary split failure");
          }
          if (s.instance) throw new Error("duplicate split");
          s.instance = instance;
          s.opened++;
          publish(s);
          queueMicrotask(() => enroll(s, instance));
          return { drawing: "%9", instance };
        },
        async retire(source, _host, pane) {
          const s = servers.get(source.socket)!;
          if ("instance" in pane && s.instance === pane.instance) {
            s.instance = null;
            publish(s);
          }
        },
      }),
    });
  });

  afterAll(async () => {
    await daemon?.stop();
    rmSync(projectDir, { recursive: true, force: true });
  });

  const args = (): string[] => [
    "cc-candybar",
    "--config",
    path.join(projectDir, "lanes.json5"),
  ];
  // Each session in a tmux server of its own, so no other test's session
  // takes its pane.
  // A client in the pane names the process that ran it, as every shipped
  // client does. A wrapper can stand between the pane root and Claude.
  const inTmux = (sid: string): ReportedHints => ({
    tmux: {
      socket: server(sid).socket,
      server: server(sid).serverPid,
      pane: "%7",
      truecolor: null,
    },
    parentPid: server(sid).agent,
  });
  const renderIn = (sid: string, dir = projectDir): Promise<Frame> =>
    render(daemon, sid, dir, inTmux(sid), args());
  // The session's renderer, chosen as the menu's row writes it.
  const choose = async (sid: string, renderer: Renderer) =>
    await click(
      daemon,
      drawnLink(
        daemon,
        effectsUrl([
          { verb: VERB_SET_STATE, args: [sid, RENDERER_SETTING, renderer] },
        ]),
      ),
    );
  // The text a frame draws bold: the renderer in force, in its list.
  const boldText = (frame: Frame): string =>
    frame.rows
      .flatMap(({ runs }) => runs)
      .filter((run) => run.attrs?.includes("bold") === true)
      .map((run) => run.text)
      .join("");
  test("a render that names no invoker opens no pane", async () => {
    const sid = "invoker-less";
    const { parentPid: _invoker, ...observed } = inTmux(sid);
    await render(daemon, sid, projectDir, observed, args());
    await render(daemon, sid, projectDir, observed, args());
    expect(server(sid).opened).toBe(0);
    expect(server(sid).instance).toBeNull();
  });

  test("a renderer saved through the menu reaches a fresh session on its first render", async () => {
    const sid = "lane-pane-config";
    const file = path.join(projectDir, "pane.json5");
    writeFileSync(file, CONFIG);
    // The editor reports a tmux pane, so the tmux pane is offered to it, but
    // that pane's Claude record holds another session: no pane opens for the
    // editor, and its statusline keeps the bar and the save beside it.
    const editor = "lane-pane-editor";
    const bar = (session: string) =>
      render(
        daemon,
        session,
        projectDir,
        session === sid || session === editor ? inTmux(sid) : {},
        ["cc-candybar", "--config", file],
      );
    const follow = async (session: string, label: string) => {
      const frame = await bar(session);
      const link = linksOf(frame).find((l) => l.text.startsWith(label));
      if (link === undefined)
        throw new Error(`no link "${label}" in:\n${textOf(frame)}`);
      await click(daemon, link.url);
    };
    const openRenderer = async (session: string) => {
      await click(
        daemon,
        urlWriting(await bar(session), SETTINGS_ANCHOR, SETTINGS_OPEN),
      );
      await click(
        daemon,
        urlWriting(await bar(session), "candybar.tab", "look"),
      );
      await follow(session, "📺 renderer");
    };

    await openRenderer(editor);
    await follow(editor, RENDERERS.tmux.label);
    expect(readFileSync(file, "utf8")).toBe(CONFIG);
    await follow(editor, "💾 save 1");

    await bar(sid);
    const source = server(sid);
    await placements.waitFor(
      () => source.opened === 1,
      "the saved renderer to open its cold source on a fresh session's render",
    );
    // Inspect the saved controls in another fresh Claude session outside
    // tmux. The enrolled pane now owns the drawing surface at sid.
    const settingsReader = "fresh-settings-reader";
    await openRenderer(settingsReader);
    const fresh = textOf(await bar(settingsReader));
    expect(boldText(await bar(settingsReader))).toContain(RENDERERS.tmux.label);
    expect(fresh).not.toContain("💾 save");
    expect(source.opened).toBe(1);
    await render(daemon, "unrelated-tool", projectDir, inTmux(sid), args());
    expect(source.instance).not.toBeNull();
    source.session = "lane-pane-next";
    await render(daemon, "lane-pane-next", projectDir, inTmux(sid), args());
    await placements.waitFor(
      () => source.instance === null,
      "the next session's disabled bar pane setting",
    );
  });

  // `! cndy tmux` at a session's prompt: the command writes the session's own
  // config layer and asks the daemon nothing, so what switches the bar is the
  // daemon hearing that file.
  test("cc-candybar tmux, then native, switches only the session it runs in", async () => {
    const sid = "renderer-command";
    const other = "renderer-command-other";
    await renderIn(sid);
    await renderIn(other);
    const files = sessionConfigFileOn(hostOf(env));
    // The command writes only into a directory the daemon made for the
    // session, which its first draw's context write makes.
    await eventually(
      async () => existsSync(path.join(sessionsDir(hostOf(env)), sid)),
      "the session's directory, made by its first draw",
    );
    const run = (renderer: Renderer) =>
      rendererPlan(renderer, [], { CLAUDE_CODE_SESSION_ID: sid }, files);
    const heard = (what: string, held: () => boolean) =>
      eventually(async () => {
        poll.sweep();
        await renderIn(sid);
        await renderIn(other);
        return held();
      }, what);

    expect(run("tmux").code).toBe(0);
    await heard(
      "the session's tmux pane, opened from its config file",
      () => server(sid).instance !== null,
    );
    expect(server(sid).opened).toBe(1);
    expect(server(other).opened).toBe(0);

    expect(run("native").code).toBe(0);
    await heard(
      "the session's tmux pane, closed from its config file",
      () => server(sid).instance === null,
    );
    expect(server(other).opened).toBe(0);
  });

  test("a hidden pane keeps its handoff and shows the cleared session on return", async () => {
    const sid = "handoff-start";
    const next = "handoff-next";
    const source = server(sid);
    const files = [sid, next].map((mark) => {
      const file = path.join(projectDir, mark + ".json5");
      writeFileSync(
        file,
        JSON.stringify({
          globals: { renderer: "tmux", tmuxTransitions: false },
          segments: { mark: { template: mark } },
          root: { h: ["mark"] },
        }),
      );
      return ["cc-candybar", "--config", file];
    });
    const ask = async (session: string, config: string[], parentPid?: number) =>
      textOf(
        await render(
          daemon,
          session,
          projectDir,
          {
            ...inTmux(sid),
            ...(parentPid !== undefined && { parentPid }),
          },
          config,
        ),
      );
    await ask(sid, files[0]!);
    await placements.waitFor(
      () => source.text?.includes(sid) === true,
      "the original session's first pane frame",
    );
    const instance = source.instance;
    expect(instance).not.toBeNull();
    expect(await ask(sid, files[0]!)).toContain(HANDOFF_BUTTON);
    source.view = "hidden";
    publish(source);
    await placements.waitFor(
      () => source.placement === false,
      "the enrolled pane is hidden",
    );
    expect(await ask(sid, files[0]!)).toContain(HANDOFF_BUTTON);
    await ask(next, files[1]!, source.root);
    await ask("unrelated-handoff", files[0]!, process.pid);
    source.session = next;
    expect(await ask(next, files[1]!, source.root)).toContain(HANDOFF_BUTTON);
    // A hidden pane goes on drawing its session at the rate of an unseen
    // one, so whether it has drawn the new session yet is a race with the
    // election; what returning must keep is the pane itself.
    delete source.view;
    publish(source);
    await placements.waitFor(
      () => source.text?.includes(next) === true,
      "the new session draws on return",
    );
    expect(source.instance).toBe(instance);
    expect(source.opened).toBe(1);
    source.view = "closed";
    publish(source);
    await placements.waitFor(
      () => source.instance === null,
      "source closure retires the drawing pane",
    );
  });

  test("a draft pane preference reaches the host only after Save", async () => {
    const sid = "lane-draft";
    const file = path.join(projectDir, "pane-draft.json5");
    const bar = () =>
      render(daemon, sid, projectDir, inTmux(sid), [
        "cc-candybar",
        "--config",
        file,
      ]);
    const held = server(sid);
    writeFileSync(file, CONFIG);
    await click(
      daemon,
      urlWriting(await bar(), SETTINGS_ANCHOR, SETTINGS_OPEN),
    );
    await click(
      daemon,
      urlWriting(await bar(), EDIT_MODE_KEY, EDIT_MODE_ARRANGE),
    );
    await choose(sid, "tmux");
    const draft = await bar();
    expect(readFileSync(file, "utf8")).toBe(CONFIG);
    expect(held.instance).toBeNull();

    const save = linksOf(draft).find((link) => link.text === "✓ save");
    expect(save).toBeDefined();
    await click(daemon, save!.url);
    await placements.waitFor(
      () => held.instance !== null,
      "the saved bar pane to open",
    );
    expect(readFileSync(file, "utf8")).toContain('renderer: "tmux"');
  });

  test("a first off declaration closes a split left by a previous host", async () => {
    const sid = "lane-pane-previous";
    const held = server(sid);
    held.instance = randomUUID();
    enroll(held, held.instance);
    await renderIn(sid);
    await placements.waitFor(
      () => held.instance === null,
      "the previous host's split to close",
    );
  });

  test("an enabled pane retries a temporary split failure", async () => {
    const sid = "lane-pane-retry";
    const held = server(sid);
    held.fail = true;
    await renderIn(sid);
    await choose(sid, "tmux");
    await eventually(
      () =>
        logLines(env).some((line) => line.includes("temporary split failure")),
      "the first split to fail",
    );
    await eventually(async () => {
      await renderIn(sid);
      return held.instance !== null;
    }, "the configured pane to open on retry");
  });

  test("another process resuming an enabled conversation keeps both pane bars", async () => {
    const sid = "lane-pane-resumed";
    const beside = sid + "-beside";
    const held = server(sid);
    const sibling = server(beside);
    sibling.session = sid;
    await renderIn(sid);
    await choose(sid, "tmux");
    await placements.waitFor(() => held.instance !== null, "the first pane to open");
    const original = held.instance;
    await render(daemon, sid, projectDir, inTmux(beside), args());
    await placements.waitFor(() => sibling.instance !== null, "the sibling pane to open");
    await renderIn(sid);
    expect(held.instance).toBe(original);
    expect(sibling.instance).not.toBeNull();
  });

  test("an enabled session moves its bar to the newly reported pane at the same lane setting", async () => {
    const sid = "lane-pane-moved";
    const next = `${sid}-new`;
    const held = server(sid);
    const replacement = server(next);
    replacement.session = sid;
    replacement.agent = held.agent;
    await renderIn(sid);
    await choose(sid, "tmux");
    await placements.waitFor(
      () => held.instance !== null,
      "the original pane to open",
    );

    await render(daemon, sid, projectDir, inTmux(next), args());
    await placements.waitFor(
      () => replacement.instance !== null && held.instance === null,
      "the replacement pane to open and the previous pane to close",
    );
  });

  // A click that writes no config file reloads no entry, however many
  // directories render that config. The directories are this test's own, so
  // every load of their entries is here: each opens once, and after that only
  // the config its origin's watch moved, hearing the config rewritten after
  // the click, loads it again. A click that landed a write would discover its
  // origins again for its landing; a write of its own to the config would
  // leave the file changed before the rewrite.
  test("a lane switch's click reloads no entry; the config's own rewrite reloads each one", async () => {
    const sid = "lane-no-reload";
    // [LAW:no-ambient-temporal-coupling] Read from the log as it stands once
    // a barrier's event has landed, so it holds every line logged before:
    // a render that went plainly writes no event to wait on.
    const landedDiscoveries = (lines: readonly string[]) =>
      lines.filter((line) => line.includes("config discovery why=landed"));
    const before = landedDiscoveries(await landedLog(daemon, projectDir));

    const root = realpathSync(
      mkdtempSync(path.join(os.tmpdir(), "cc-candybar-lane-reload-")),
    );
    try {
      const cfg = path.join(root, "reload.json5");
      writeFileSync(cfg, CONFIG);
      const dirs = ["a", "b", "c"].map((d) => path.join(root, d));
      for (const [i, d] of dirs.entries()) {
        mkdirSync(d);
        await render(daemon, `${sid}-${i}`, d, inTmux(`${sid}-${i}`), [
          "cc-candybar",
          "--config",
          cfg,
        ]);
      }
      const written = (): bigint => statSync(cfg, { bigint: true }).mtimeNs;
      const unwritten = written();
      await choose(`${sid}-0`, "tmux");
      const clicked = `set-state: ${RENDERER_SETTING}=tmux (session=${sid}-0)`;
      // The click's one file write, landed: the setting in the session's own
      // config layer.
      const layer = path.join(
        sessionsDir(hostOf(env)),
        `${sid}-0`,
        SESSION_FILES.config,
      );
      await eventually(
        () =>
          logLines(env).some((l) => l.includes(clicked)) &&
          existsSync(layer) &&
          readFileSync(layer, "utf8").includes(RENDERER_SETTING),
        "the session's config layer written after the click",
      );
      expect(written()).toBe(unwritten);
      const causes = (lines: readonly string[], d: string): string[] =>
        lines
          .filter((l) =>
            l.includes(
              ` config loaded projectDir=${valueOf(d)} cwd=${valueOf(d)} `,
            ),
          )
          // A logfmt value: bare, or a JSON string.
          .map((l) => / cause=("(?:[^"\\]|\\.)*"|\S+) /.exec(l)![1]!);
      // The positive control: each entry draws the rewritten config, so its
      // watch delivered the rewrite, and an event the click caused would
      // have been delivered before it.
      const reloaded = CONFIG.replace("a lane mark", "a reloaded mark");
      writeAtomic(cfg, reloaded);
      poll.sweep();
      await eventually(
        async () =>
          (
            await Promise.all(
              dirs.map((d, i) =>
                render(daemon, `${sid}-${i}`, d, inTmux(`${sid}-${i}`), [
                  "cc-candybar",
                  "--config",
                  cfg,
                ]),
              ),
            )
          ).every(
            (drawn, i) =>
              textOf(drawn).includes("a reloaded mark") ||
              server(`${sid}-${i}`).text?.includes("a reloaded mark"),
          ),
        "each entry's draw of the rewritten config",
      );
      const landed = await landedLog(daemon, projectDir);
      for (const d of dirs) {
        const [opened, ...reloads] = causes(landed, d);
        expect(opened).toBe("open");
        expect(new Set(reloads)).toEqual(new Set(["config"]));
      }
      expect(landedDiscoveries(landed)).toEqual(before);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
