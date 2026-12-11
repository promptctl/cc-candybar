// The terminal is a real attached tmux PTY. The AppKit fixture supplies its
// measured screen rectangle. The private daemon and both engines are packaged.
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { daemonArgs } from "../../../src/daemon/acquire";
import { linksOf } from "../../../src/click/read";
import { textOf } from "../../../src/render/frame";
import { endpointOf } from "../../../scripts/lib/daemon/wire";
import { frameRequest, renderBody } from "../../helpers/daemon-e2e";
import { paneSessionRecord } from "../../helpers/pane-session-record";
import {
  stagePanel,
  windowStats,
  type TestTerminalPlacement,
} from "../../helpers/packaged-webkit";
import { restartTerminal } from "../../helpers/restart-terminal";
import {
  prepareIsolatedDaemonEnv,
  spawnDaemonWithEnv,
} from "../../helpers/spawn-isolated-daemon";
import { TEST_ENV } from "../../helpers/session-environment";
import { sessionProbe } from "../../helpers/stage-window-replay";
import { atTestEnd, eventually, testDir } from "../../helpers/test-end";
import { windowTerminal } from "../../helpers/window-terminal";

interface Geometry {
  number: number;
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
  covered: boolean;
  screenLocked: boolean;
  terminalLeft: number;
  terminalTop: number;
}

(process.platform === "darwin" ? test : test.skip)(
  "the fitted window follows its terminal while a separate shell keeps receiving fresh status",
  async () => {
    const root = testDir("ccb-checkpoint-");
    const evidence = process.env.CANDYBAR_CHECKPOINT_DIR ?? root;
    fs.mkdirSync(evidence, { recursive: true });
    const { bundle, assets, probe } = stagePanel(
      root,
      sessionProbe("window-session") +
        "\nCandybarSession.captureWindowSession();",
    );
    fs.writeFileSync(
      path.join(assets, "fixture-terminal"),
      "private AppKit terminal",
    );
    execFileSync("swiftc", [
      "bar-window-native/tests/cover/main.swift",
      "-o",
      path.join(root, "bin", "fixture-cover"),
    ]);
    const config = path.join(root, "window.json"),
      remoteConfig = path.join(root, "remote.json");
    const variables = {
      marker: { kind: "input", path: "model.display_name" },
      picked: { kind: "state", key: "picked", default: "untouched" },
    };
    const select = (nativeEngine: "webkit" | "node") =>
      fs.writeFileSync(
        config,
        JSON.stringify({
          globals: {
            renderer: nativeEngine === "webkit" ? "web" : "native",
            nativeEngine,
            transitions: false,
          },
          variables,
          actions: { choose: { set: "picked", to: "selected" } },
          segments: {
            label: {
              template:
                '{{ .marker }} {{ action "choose" "choose" }} {{ .picked }} {{ if eq .hover "choose" }}hovered{{ end }}',
            },
          },
          root: { h: ["label"] },
        }),
      );
    select("webkit");
    fs.writeFileSync(
      remoteConfig,
      JSON.stringify({
        globals: { nativeEngine: "node" },
        variables,
        segments: { label: { template: "{{ .marker }}" } },
        root: { h: ["label"] },
      }),
    );
    const claude = path.join(root, "claude");
    const term = await windowTerminal(root, "checkpoint", {
      ...TEST_ENV,
      CLAUDE_CONFIG_DIR: claude,
    });
    const pid = Number(
      term.tty("display-message", "-p", "-t", term.pane, "#{pane_pid}"),
    );
    const record = paneSessionRecord(claude, pid);
    let session = "before-clear";
    record(session);
    const isolated = prepareIsolatedDaemonEnv("ck");
    const host = await spawnDaemonWithEnv(isolated.env, (env) => ({
      bin: process.execPath,
      args: daemonArgs(path.resolve("dist/index.mjs"), env),
    }));
    const draw = (
      marker: string,
      terminal = term,
      sid = session,
      parent = pid,
    ) => {
      const [columns, rows] = terminal
        .tty(
          "display-message",
          "-p",
          "-t",
          terminal.pane,
          "#{pane_width} #{pane_height}",
        )
        .split(" ")
        .map(Number);
      if (!columns || !rows)
        throw Error("Private tmux did not report the source pane size");
      const body = renderBody(
        sid,
        root,
        { termCols: columns, termRows: rows, parentPid: parent },
        ["cc-candybar", "--config", config],
      );
      return frameRequest(host.sockPath, {
        ...body,
        ...terminal.hints,
        client: { kind: "node", bundle, source: null },
        hookData: {
          ...body.hookData,
          model: { id: marker, display_name: marker },
        },
      });
    };
    const hostLog = () =>
      fs.readFileSync(endpointOf(host.sockPath).log, "utf8");
    const original = "check-original",
      successor = "check-successor";
    const ssh = process.env.CANDYBAR_RESTART_SSH;
    if (ssh !== undefined && ssh !== "localhost")
      throw Error("This private socket requires localhost SSH");
    const remote = restartTerminal(
      root,
      remoteConfig,
      [process.execPath, bundle],
      { ...isolated.env, CC_CANDYBAR_NAME: "checkpoint-ssh" },
      ssh === "localhost",
    );
    atTestEnd("private checkpoint terminal shell", remote.close);
    expect(await remote.ready()).toBe("ready");
    let requestNo = 0;
    const startup: { marker: string; fresh: boolean; output: string }[] = [];
    const stages: Record<string, unknown>[] = [];
    const report = () =>
      fs.writeFileSync(
        path.join(evidence, "checkpoint.json"),
        JSON.stringify(
          {
            host: host.child.pid,
            transport: ssh ?? "controlled shell",
            startup,
            stages,
          },
          null,
          2,
        ),
      );
    async function status(label: string, observed: unknown = {}) {
      const sent = Date.now();
      const answer = await remote.request(++requestNo);
      stages.push({
        label,
        sent,
        received: Date.now(),
        observed,
        marker: answer.marker,
        fresh: answer.fresh,
        output: answer.output,
      });
      report();
      expect(answer.fresh).toBe(true);
    }
    const pose: TestTerminalPlacement = {
      dx: 0,
      dy: 0,
      columns: 146,
      rows: 36,
      state: "visible",
    };
    const place = (change: Partial<TestTerminalPlacement>) =>
      probe("", "", Object.assign(pose, change));
    const box = async (
      marker: string,
      matches: (box: Geometry) => boolean,
      description: string,
    ) => {
      let value: Geometry | undefined;
      await eventually(
        async () => {
          value = (await probe(marker, "", "geometry")) as Geometry;
          return matches(value);
        },
        () => description + "; last observed " + JSON.stringify(value),
      );
      return value!;
    };
    const reservations = () =>
      term
        .tty(
          "list-panes",
          "-t",
          term.pane,
          "-F",
          "#{pane_left} #{pane_top} #{pane_width} #{pane_height} #{pane_start_command}",
        )
        .split("\n")
        .filter((line) => line.includes("cc-candybar-window-"))
        .map((line) => line.split(" ", 4).map(Number));
    const inReservedCells = (b: Geometry) => {
      const strips = reservations();
      if (strips.length !== 1) return false;
      const [left, top, width, height] = strips[0]!;
      return (
        b.visible &&
        b.x === b.terminalLeft + 8 * left! &&
        b.y === b.terminalTop - 16 * (top! + height!) &&
        b.width === width! * 8 &&
        b.height === height! * 16
      );
    };
    const owner = async (name: string) => {
      const stats = await windowStats(host.sockPath);
      expect(stats.pid).toBe(host.child.pid);
      const owner = stats.renderers.find((r) => r.name === name)?.process;
      if (owner?.kind !== "process") throw Error("Missing renderer " + name);
      return owner.memory.pid;
    };
    const capture = async (marker: string, label: string) => {
      const live = await probe(
        marker,
        "return opener.recordedSession(" + JSON.stringify(label) + ",window)",
      );
      fs.writeFileSync(
        path.join(evidence, label + ".json.gz"),
        gzipSync(JSON.stringify(live)),
      );
    };
    const fresh = async (marker: string) => {
      const frame = await draw(marker);
      expect(textOf(frame)).toContain(marker);
      return frame;
    };
    try {
      await eventually(async () => {
        const answer = await remote.request(++requestNo);
        startup.push(answer);
        report();
        return answer.fresh;
      }, "a first fresh independent terminal answer");
      await fresh(original);
      const generation = await owner("checkpoint~webkit");
      const rest = await box(
        original,
        (b) => inReservedCells(b) && b.width === 146 * 8,
        "resting reservation",
      );
      await status("attached", { generation, rest });
      const remotePid = await owner("checkpoint-ssh");
      const choose =
        "Array.from(document.querySelectorAll('[role=button]')).find(el=>el.textContent.includes('choose'))";
      await probe(
        original,
        `const el=${choose};const r=el.getBoundingClientRect();el.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,clientX:r.x+r.width/2,clientY:r.y+r.height/2}));return true`,
      );
      await eventually(
        async () =>
          (await probe(
            original,
            "return document.querySelector('main').textContent.includes('hovered')",
          )) === true,
        "the hover reaches the fitted bar",
      );
      await probe(
        original,
        `(${choose}).dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0}));return true`,
      );
      await eventually(
        async () => textOf(await fresh(original)).includes("selected"),
        "the host commits the window click",
      );
      await place({ dx: 32, dy: -16 });
      const moved = await box(
        original,
        (b) => b.x === rest.x + 32 && b.y === rest.y - 16,
        "translated reservation",
      );
      expect([moved.width, moved.height]).toEqual([rest.width, rest.height]);
      await status("moved", moved);
      await place({ columns: 100 });
      await term.resize(100, 36);
      await fresh(original);
      const narrow = await box(
        original,
        (b) => inReservedCells(b) && b.width === 800,
        "100-column reservation",
      );
      await status("resized", narrow);
      await place({ state: "covered" });
      const covered = await box(
        original,
        (b) => b.covered,
        "cover above the real bar in WindowServer",
      );
      await fresh(original);
      await status("covered", covered);
      await place({ state: "hidden" });
      const hidden = await box(
        original,
        (b) => !b.visible,
        "the panel hides with its terminal",
      );
      await fresh(original);
      await status("ordered-out", hidden);
      await place({ state: "visible" });
      await box(
        original,
        (b) => b.visible && !b.covered,
        "uncovered and shown",
      );
      await capture(original, "before-detach");
      await term.detach();
      await fresh(original);
      const detached = await box(
        original,
        (b) => !b.visible,
        "tmux client detached",
      );
      await status("detached", detached);
      await term.attach();
      await fresh(original);
      const attached = await box(
        original,
        (b) => b.visible,
        "tmux client reattached",
      );
      expect(await owner("checkpoint~webkit")).toBe(generation);
      await status("reattached", attached);
      session = "after-clear";
      record(session);
      const cleared = await fresh(successor);
      expect(textOf(cleared)).toContain("selected");
      await eventually(
        () =>
          /sid=after-clear .*continues=before-clear .*continued=copied/.test(
            hostLog(),
          ),
        "successor copies the original session",
      );
      const beforeQuit = await box(successor, inReservedCells, "successor bar");
      await status("clear", beforeQuit);
      await eventually(() => {
        return (
          reservations().length === 1 &&
          /panel sid="before-clear" detached/.test(hostLog())
        );
      }, "only the successor owns the reservation and native panel");
      // Hold this private executable away while the process is down, so the
      // independent request is known to complete before restart.
      const executable = path.join(root, "bin", "cc-candybar-window");
      fs.renameSync(executable, executable + ".held");
      process.kill(generation, "SIGTERM");
      const down = /renderer checkpoint~webkit.*(?:down|disconnected|SIGTERM)/s;
      await eventually(async () => {
        try {
          await draw("while-down");
          return false;
        } catch (error) {
          if (down.test(String(error))) return true;
          throw error;
        }
      }, "bound WebKit reports unavailability");
      await status("GUI unavailable", { generation });
      expect(await owner("checkpoint-ssh")).toBe(remotePid);
      fs.renameSync(executable + ".held", executable);
      await eventually(async () => {
        try {
          return textOf(await draw(successor)).includes(successor);
        } catch (error) {
          if (down.test(String(error))) return false;
          throw error;
        }
      }, "same configuration recovers");
      const replacement = await owner("checkpoint~webkit");
      expect(replacement).not.toBe(generation);
      const recovered = await box(
        successor,
        inReservedCells,
        "recovered panel",
      );
      expect([
        recovered.x,
        recovered.y,
        recovered.width,
        recovered.height,
      ]).toEqual([
        beforeQuit.x,
        beforeQuit.y,
        beforeQuit.width,
        beforeQuit.height,
      ]);
      await status("GUI recovered", { replacement, geometry: recovered });
      // The independent fixture uses the same visible strip. Capture the
      // recovered session's updated child before the sibling panel occludes it.
      await fresh("successor-only");
      const sibling = await windowTerminal(
        testDir("ccb-sibling-"),
        "checkpoint",
        {
          ...TEST_ENV,
          CLAUDE_CONFIG_DIR: claude,
        },
      );
      await sibling.resize(pose.columns, pose.rows);
      const siblingPid = Number(
        sibling.tty("display-message", "-p", "-t", sibling.pane, "#{pane_pid}"),
      );
      paneSessionRecord(claude, siblingPid)("sibling");
      const siblingMark = "sibling-only";
      await draw(siblingMark, sibling, "sibling", siblingPid);
      await box("sibling", (b) => b.visible, "independent second panel");
      let lastOwnershipObservation: unknown;
      await eventually(
        async () => {
          const observation = (await probe(
            "successor-only",
            `
        const children=Array.from(opener.testChildWindows.entries()).map(([attachment,child])=>({
          attachment,
          session:Array.from(opener.testAttachments.values()).find(panel=>panel.attachment===attachment)?.session,
          closed:child.closed,
          body:child.document.body?.textContent?.slice(0,160)
        }));
        const frames=opener.recordedSession().frames;
        const text=f=>f.dom.flat().map(run=>run.text).join("");
        const panelStates=opener.recordedSession().events
          .filter(event=>event.kind==="command"&&event.command?.kind==="panelState")
          .map(event=>event.command);
        return {
          children,
          panelStates,
          hasSiblingFrame:frames.some(f=>f.session==="sibling" && text(f).includes("sibling-only")),
          hasSuccessorFrame:frames.some(f=>f.session==="after-clear" && text(f).includes("successor-only")),
          hasMisroutedSibling:frames.some(f=>f.session==="after-clear" && text(f).includes("sibling-only")),
          hasMisroutedSuccessor:frames.some(f=>f.session==="sibling" && text(f).includes("successor-only")),
          frames:frames.slice(-8).map(f=>({session:f.session,text:text(f).slice(0,200)}))
        };
      `,
          )) as {
            children?: { attachment: string; session?: string; closed: boolean; body?: string }[];
            panelStates?: { session: string; state: string; reason?: string }[];
            hasSiblingFrame?: boolean;
            hasSuccessorFrame?: boolean;
            hasMisroutedSibling?: boolean;
            hasMisroutedSuccessor?: boolean;
            frames?: { session: string; text: string }[];
          };
          lastOwnershipObservation = observation;
          const children = observation.children ?? [];
          const siblingState = observation.panelStates
            ?.filter((state) => state.session === "sibling")
            .at(-1);
          const siblingHasExpectedContent = children.some(
            (child) => child.session === "sibling" && child.body?.includes("sibling-only"),
          );
          const successorHasExpectedContent = children.some(
            (child) => child.session === "after-clear" && child.body?.includes("successor-only"),
          );
          const siblingPresentabilityHandled =
            siblingState?.state === "ready"
              ? observation.hasSiblingFrame === true
              : siblingState?.state === "hidden" &&
                siblingState.reason === "Panel is fully obscured" &&
                observation.hasSiblingFrame === false;
          return (
            siblingHasExpectedContent &&
            successorHasExpectedContent &&
            siblingPresentabilityHandled &&
            observation.hasSuccessorFrame === true &&
            observation.hasMisroutedSibling === false &&
            observation.hasMisroutedSuccessor === false
          );
        },
        () =>
          "each WebKit child keeps its session content and only presentable panels paint; last observation " +
          JSON.stringify(lastOwnershipObservation),
      );
      await capture("successor-only", "after-quit");
      select("node");
      await eventually(async () => {
        const frame = await fresh("live-node");
        return linksOf(frame).some((link) => link.url.includes("/checkpoint/"));
      }, "the same terminal switches live to Node");
      await status("switched to Node", {
        node: await owner("checkpoint"),
        remotePid,
      });
    } catch (error) {
      report();
      throw new Error(String(error) + "\n" + hostLog().slice(-5500), {
        cause: error,
      });
    }
  },
  120000,
);
