// Exercise the packaged page against the real daemon and WebKit process tree.
import fs from "node:fs";
import path from "node:path";
import { daemonArgs } from "../../../src/daemon/acquire";
import { TEST_ENV } from "../../helpers/session-environment";
import {
  stagePanel,
  stageBundle,
  stageRenderer,
} from "../../helpers/packaged-webkit";
import {
  PROTOCOL_VERSION,
  TOTAL_BUDGET_MS,
} from "../../../src/daemon/foundations/protocol";
import { ALL_GESTURES, HOVER } from "../../../src/click/gesture.js";
import { openFrameStream } from "../../../src/daemon/client-frames.js";
import { panelRows } from "../../../src/bar-window/panel-rows.js";
import { linksOf } from "../../../src/click/read";
import { parseFrame, textOf } from "../../../src/render/frame";
import {
  sendRender,
  type RenderAsk,
} from "../../../scripts/lib/daemon/requests";
import { endpointOf } from "../../../scripts/lib/daemon/wire";
import { chargeProbe } from "../../../src/daemon/memory-report";
import { processLauncher } from "../../helpers/host";
import {
  click,
  clickAnswer,
  frameRequest,
  renderBody,
} from "../../helpers/daemon-e2e";
import { sendDaemonRequest } from "../../helpers/daemon-request";
import {
  prepareIsolatedDaemonEnv,
  spawnDaemonWithEnv,
  spawnIsolatedDaemon,
} from "../../helpers/spawn-isolated-daemon";
import { eventually, testDir, untilTestEnds } from "../../helpers/test-end";

(process.platform === "darwin" ? test : test.skip)(
  "direct WebKit panels release hidden documents, allow WebAssembly without eval and route links to the right session",
  async () => {
    const root = testDir("ccb-direct-panel-");
    const {
      bundle,
      failChild,
      probe,
      owner,
      show,
      hide,
      children,
      acceptsInput,
      duringPaint,
      window: panelWindow,
      hit,
    } = stagePanel(
      root,
      fs.readFileSync("test/fixtures/webkit-background-probe.js", "utf8"),
    );
    const config = path.join(root, "panel.json");
    fs.writeFileSync(
      config,
      JSON.stringify({
        globals: { renderer: "web", nativeEngine: "webkit" },
        variables: {
          marker: { kind: "input", path: "model.display_name" },
          picked: { kind: "state", key: "picked", default: "untouched" },
          trap: { kind: "state", key: "trap", default: "clean" },
          settled: { kind: "state", key: "settled", default: "unsettled" },
        },
        actions: {
          choose: { set: "picked", to: "plain", on: { "alt+left": "modify" } },
          modify: { do: ["markModified", "applyLook"] },
          markModified: { set: "picked", to: "modified" },
          settle: { set: "settled", to: "settled" },
          applyLook: {
            settings: [
              { key: "shade", value: "muted" },
              {
                preset: "default",
                placement: "mark",
                segment: "mark",
                setting: "leftEndcap",
                value: "prism",
              },
              {
                preset: "default",
                placement: "mark",
                segment: "mark",
                setting: "rightEndcap",
                value: "flame",
              },
            ],
          },
        },
        segments: {
          mark: {
            template:
              '{{ .marker }} {{ if eq .marker "returned" }}{{ action "markModified" "latest" }}{{ else }}{{ action "choose" "choose" }}{{ end }} {{ .picked }} {{ .trap }} {{ .shade.effective }}/{{ .settings.leftEndcap }}/{{ .settings.rightEndcap }} {{ if eq .hover "choose" }}over-item{{ end }} {{ action "settle" "settle" }} {{ .settled }}',
          },
        },
        root: { h: ["mark"] },
      }),
    );
    const isolated = prepareIsolatedDaemonEnv("ccb-direct-host");
    const daemon = await spawnDaemonWithEnv(isolated.env, (env) => ({
      bin: process.execPath,
      args: daemonArgs(path.resolve("dist/index.mjs"), env),
    }));
    const request = (sid: string, label = sid): RenderAsk => {
      const body = renderBody(sid, root, {}, [
        "cc-candybar",
        "--config",
        config,
      ]);
      return {
        ...body,
        client: { kind: "node", bundle, source: null },
        env: { ...TEST_ENV, CC_CANDYBAR_NAME: "direct" },
        hookData: {
          ...body.hookData,
          model: { id: "test", display_name: label },
        },
      };
    };
    const draw = (sid: string, label = sid) =>
      frameRequest(daemon.sockPath, request(sid, label));
    const a = "alpha-private-bar",
      b = "beta-private-bar";
    // Two places on the screen, in AppKit coordinates, one row of cells tall.
    const PANEL = { x: 40, y: 300, width: 640, height: 24 },
      OTHER = { x: 120, y: 520, width: 480, height: 24 };
    // Compare the actual direct DOM to the published window frame used by
    // the legacy page, including styles and gesture roles. Close the
    // reference subscription before dispatching any pointer event.
    const projection =
      "return Array.from(document.querySelectorAll('.row'),row=>Array.from(row.children,el=>({text:el.textContent,action:el.dataset.action ?? null, clickable:el.matches('[role=button]'),color:el.style.color,background:el.style.backgroundColor,attrs:el.className})))";
    const reference = async (sid: string) => {
      const answer = Promise.withResolvers<ReturnType<typeof panelRows>>();
      const stream = openFrameStream(
        daemon.sockPath,
        sid,
        "window",
        (response) => {
          if (response.ok && "frame" in response)
            answer.resolve(panelRows(response.frame));
          else answer.reject(new Error(JSON.stringify(response)));
        },
        (end) => answer.reject(new Error(JSON.stringify(end))),
        { id: "legacy-test", gestures: [...ALL_GESTURES, HOVER], hover: null },
      );
      try {
        return await answer.promise;
      } finally {
        stream.close();
      }
    };
    const parity = async (sid: string) => {
      const frame = await reference(sid);
      // The subscription draws its capped frame rate. The direct panel reports
      // its local display clock at the same spot, in the same style.
      let badges = 0;
      const expected = frame.map((row) => ({
        ...row,
        runs: row.runs.flatMap((run, index, runs) => {
          if (/^≤\d+$/.test(run.text) && runs[index + 1]?.text === " fps") {
            badges++;
            return [{ ...run, text: "display" }];
          }
          if (run.text === " fps" && /^≤\d+$/.test(runs[index - 1]?.text ?? ""))
            return [];
          return [run];
        }),
      }));
      expect(badges).toBe(1);
      // Normalize CSS colours with the same WebKit CSSOM that reads both
      // sides. Compare every projected glyph, action, style and attribute.
      const old = await probe(
        sid,
        `const style = document.createElement("span").style; const color = value => {style.color=value;return style.color};return ${JSON.stringify(expected)}.map(row=>row.runs.map(run=>{const reverse=run.attrs?.includes("reverse");return {text:run.text,action:run.action??null,clickable:run.clickable,attrs:(run.attrs??[]).join(" "),color:color(reverse?(run.bg||"Canvas"):(run.fg||"CanvasText")),background:color(reverse?(run.fg||"CanvasText"):(run.bg||"transparent"))}}))`,
      );
      expect(await probe(sid, projection)).toEqual(old);
      return expected.length;
    };
    // [LAW:no-ambient-temporal-coupling] The daemon accepts a height only
    // from the current attachment. Its receipt follows native's initial
    // hidden transition, which would otherwise cancel an early return.
    const measured = (
      session: string,
      stage: "empty" | "initial" | "replacement",
    ) => {
      const panel = `panel sid="${session}"`;
      const since = stage === "replacement" ? `${panel} lost:.*` : "";
      const rows = stage === "empty" ? "0" : "[1-9]";
      const receipt = new RegExp(`${since}${panel} content rows=${rows}`, "s");
      return eventually(
        () =>
          receipt.test(
            fs.readFileSync(endpointOf(daemon.sockPath).log, "utf8"),
          ),
        `the ${stage} height from ${session}`,
      );
    };
    try {
      await draw(a);
      await measured(a, "initial");
      expect(await owner(a, "return panelWork.scriptPolicy()")).toBe(
        "WebAssembly only",
      );
      await show(a, PANEL);
      await owner(b, "panelWork.empty.add(marker); return true;");
      await draw(b);
      await measured(b, "empty");
      // [LAW:behavior-not-structure] Hold both AppKit and the child until
      // the visible and background sessions get fresh, actionable answers.
      const [visible] = await duringPaint(a, () =>
        Promise.all(
          [a, b].map(async (sid) => {
            const label = "inside-" + sid;
            // The native client cannot use an answer recovered by retry.
            const answer = await untilTestEnds(
              (end) =>
                sendRender(
                  daemon.sockPath,
                  request(sid, label),
                  "frame",
                  TOTAL_BUDGET_MS,
                  end,
                ),
              "one changed poll for " + sid,
            );
            if (!answer.ok || !("frame" in answer))
              throw new Error("Changed poll failed: " + JSON.stringify(answer));
            const frame = parseFrame(answer.frame);
            expect(textOf(frame)).toContain(label);
            const link = linksOf(frame).find(({ text }) => text === "choose");
            expect(link?.url).toContain("/direct~webkit/");
            return link!.url;
          }),
        ),
      );
      await click(daemon.sockPath, visible!);
      expect(textOf(await draw(a))).toContain("plain clean");
      expect(textOf(await draw(b))).toContain("untouched clean");
      expect(await children()).toEqual([a]);
      // The first usable measurement must be possible without a child.
      await owner(
        b,
        "panelWork.empty.delete(marker); panelWork.changed(marker); return true",
      );
      await measured(b, "initial");
      expect(await children()).toEqual([a]);
      // The first real height must retire the opener's measurement
      // subscription even though this session has never owned a document.
      const hiddenReads = await owner(
        b,
        `const before = panelWork.views.get(marker);
        panelWork.changed(marker);
        panelWork.changed(marker);
        return panelWork.views.get(marker) - before;`,
      );
      expect(hiddenReads).toBe(0);
      // [LAW:one-source-of-truth] One window shows whichever session holds
      // it. Every look finds the same window, filled by that session's one
      // document, and never on the screen.
      const { identity } = await panelWindow();
      const display = async (
        holder: string | null,
        frame?: typeof PANEL,
      ): Promise<void> => {
        expect(await panelWindow()).toMatchObject({
          identity,
          holder,
          visible: false,
          // The holder's document fills the whole window. Nobody's fills it
          // while nobody holds it.
          document: frame ? { width: frame.width, height: frame.height } : null,
          ...(frame && { frame }),
        });
        expect(
          await owner(
            a,
            "return testOpened.filter((child) => !child.closed).length",
          ),
        ).toBe(holder ? 1 : 0);
      };
      await display(a, PANEL);
      const rest = await parity(a);
      expect(
        await probe(
          a,
          `const fonts=await document.fonts.load('12px "Candybar Powerline"','\uE0B0');return {font:fonts.length>0,layout:getComputedStyle(document.querySelector("main")).whiteSpace};`,
        ),
      ).toEqual({ font: true, layout: "pre" });
      const choose = "document.querySelector('[data-action=choose]')";
      const press = (control: string) =>
        `${control}.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0}));return true;`;
      const move = `const el=${choose}, box=el.getBoundingClientRect(); el.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,clientX:box.x+1,clientY:box.y+1}));return true;`;
      expect(await probe(a, move)).toBe(true);
      await eventually(
        async () =>
          (await probe(
            a,
            "return document.body.textContent.includes('over-item')",
          )) === true,
        () => "hover to redraw the local session",
      );
      await probe(
        a,
        "document.documentElement.dispatchEvent(new PointerEvent('pointerleave')); return true",
      );
      const door =
        "Array.from(document.querySelectorAll('[role=button]')).find(el=>el.textContent.includes('🍫'))";
      expect(
        await probe(
          a,
          `window.markNode=Array.from(document.querySelectorAll('[data-run]')).find(el=>el.textContent.includes('${a}')); const door=${door}; door.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0})); return !!window.markNode;`,
        ),
      ).toBe(true);
      await eventually(
        async () => (await draw(a)).rows.length > rest,
        () => "the host to commit the direct panel menu click",
      );
      expect(await parity(a)).toBeGreaterThan(rest);
      expect(await probe(a, "return window.markNode.isConnected")).toBe(true);
      // An ordered-out menu loses its document. Its replacement still
      // shows the scrolled rows and accepts the next press in sequence.
      const offset = await probe(
        a,
        "document.body.scrollTop = 16; return document.body.scrollTop",
      );
      expect(offset).toBeGreaterThan(0);
      await hide(a);
      await display(null);
      await show(a, PANEL);
      await display(a, PANEL);
      expect(await probe(a, "return document.body.scrollTop")).toBe(offset);

      // Reject a replay, a retired attachment, an old generation and an input
      // claiming the sibling's scope. The next genuine modified press is an
      // ordered barrier on the same control stream.
      await probe(
        a,
        `const source=opener.testAttachments.get('${a}'), other=opener.testAttachments.get('${b}');
        const target=JSON.stringify({kind:"action",effects:[{verb:"set-state",args:['${a}',"trap","BAD"]}]});
        const send=(scope,sequence)=>webkit.messageHandlers.renderer.postMessage({...scope,kind:"panelActivate",revision:1,sequence,target});
        send(source,1);send({...source,attachment:"retired"},2);send({...source,generation:"old"},2);send(other,2);
        const el=${choose};el.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,altKey:true}));return true;`,
      );
      await eventually(
        async () =>
          textOf(await draw(a)).includes("modified clean muted/prism/flame"),
        () => "the modified action to arrive once in the right session",
      );
      expect(textOf(await draw(b))).toContain("untouched clean");

      // The switch to B comes with no terminal request between the visits.
      // B's bar is drawn once, at the top of B's rows, in the same window.
      // The host's layout for B can arrive before its hide for A.
      await show(b, OTHER);
      await hide(a);
      await display(b, OTHER);
      expect(await children()).toEqual([b]);
      expect(
        await probe(
          b,
          `const bar = document.querySelector('main').getBoundingClientRect();
          return {
            bars: document.querySelectorAll('main').length,
            sheets: document.querySelectorAll('link[rel=stylesheet]').length,
            canvases: document.querySelectorAll('canvas').length,
            viewport: [window.innerWidth, window.innerHeight],
            inView: bar.top >= 0 && bar.bottom <= window.innerHeight,
            own: document.body.textContent.includes('${b}'),
            other: document.body.textContent.includes('${a}'),
          };`,
        ),
      ).toEqual({
        bars: 1,
        sheets: 1,
        canvases: 1,
        viewport: [OTHER.width, OTHER.height],
        inView: true,
        own: true,
        other: false,
      });
      expect(await parity(b)).toBe(rest);
      // A press at the screen point over B's control lands in B's document,
      // on that control, and acts on B alone.
      const centre = (await probe(
        b,
        `const box=${choose}.getBoundingClientRect(); return {x: box.x + box.width / 2, y: box.y + box.height / 2};`,
      )) as { x: number; y: number };
      const landed = await hit(
        OTHER.x + centre.x,
        OTHER.y + OTHER.height - centre.y,
      );
      expect(landed.session).toBe(b);
      expect(landed.x).toBeCloseTo(centre.x, 0);
      expect(landed.y).toBeCloseTo(centre.y, 0);
      expect(
        await probe(
          b,
          `const el=document.elementFromPoint(${landed.x},${landed.y}).closest('[data-run]'); el.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0})); return el.dataset.action;`,
        ),
      ).toBe("choose");
      await eventually(
        async () => textOf(await draw(b)).includes("plain clean"),
        "the first press after the switch to reach B",
      );
      expect(textOf(await draw(a))).toContain("modified clean");
      await hide(b);
      await display(null);
      expect(await children()).toEqual([]);
      const before = await owner(b, "return panelWork.views.get(marker)");
      expect(textOf(await draw(b, "returned"))).toContain("returned");
      expect(await owner(b, "return panelWork.views.get(marker)")).toEqual(
        before,
      );
      // [LAW:no-ambient-temporal-coupling] Native must observe the current layout before accepting a press.
      // Sequences belong to the attachment even across replacement documents.
      await owner(
        b,
        `
        const receive = window.receiveWindow;
        const gate = new Promise(resolve => { window.allowReady = resolve; });
        window.receiveWindow = message => {
          if (message.session !== marker || message.state !== "ready") return receive(message);
          window.receiveWindow = receive;
          return gate.then(() => receive(message));
        };
        return true;`,
      );
      await show(b, OTHER);
      expect(await acceptsInput(b)).toBe(false);
      await owner(
        b,
        "window.allowReady(); delete window.allowReady; return true",
      );
      await eventually(
        async () => (await acceptsInput(b)) === true,
        "the native panel to accept input after the page is ready",
      );
      const revealed = await probe(
        b,
        `
        const accepted = !document.querySelector('[data-action=markModified]')
          .dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,cancelable:true,button:0}));
        return {accepted, draws:opener.panelWork.views.get(marker)-${before}};`,
      );
      expect(revealed).toEqual({ accepted: true, draws: 1 });
      await eventually(
        async () => textOf(await draw(b)).includes("modified clean"),
        "the control displayed immediately on reveal",
      );

      // A press from A's first visit, held past B's visit and A's return,
      // takes no effect when its answer finally comes. A press in A's second
      // visit, sent after the release, is the barrier it would have preceded.
      // The host's hide for B can arrive before its layout for A.
      await hide(b);
      await show(a, PANEL);
      await owner(a, "return panelWork.holdPress()");
      await probe(a, press(choose));
      await eventually(
        async () => (await owner(a, "return panelWork.pressHeld()")) === true,
        "the first visit's press to be held",
      );
      await show(b, OTHER);
      await hide(a);
      await display(b, OTHER);
      await hide(b);
      await show(a, PANEL);
      await display(a, PANEL);
      await owner(a, "return panelWork.releasePress()");
      await probe(a, press("document.querySelector('[data-action=settle]')"));
      await eventually(
        async () => textOf(await draw(a)).includes(" settled"),
        "the second visit's press to arrive",
      );
      expect(textOf(await draw(a))).toContain("modified clean");

      // A lost document takes its attachment, never the window.
      const scope = (sid: string) =>
        owner(sid, "return testAttachments.get(marker)?.attachment ?? null");
      const previousA = await scope(a),
        previousB = await scope(b);
      await failChild(a);
      await measured(a, "replacement");
      await eventually(
        async () => {
          const current = await scope(a);
          return typeof current === "string" && current !== previousA;
        },
        () => "a new attachment after child failure",
      );
      await show(a, PANEL);
      await display(a, PANEL);
      expect(await probe(a, "return document.body.textContent")).toContain(
        "modified clean",
      );
      expect(await scope(b)).toBe(previousB);
      expect(textOf(await draw(a))).toContain("modified clean");
      expect(await daemon.stop("SIGTERM")).toEqual({ code: 0, signal: null });
      const log = fs.readFileSync(endpointOf(daemon.sockPath).log, "utf8");
      expect(log).toMatch(
        /\[info\] renderer direct~webkit\[\d+\] exited in the daemon's close/,
      );
      expect(log).not.toContain("subscriptions name session");
    } catch (error) {
      throw new Error(
        String(error) +
          "\n" +
          fs.readFileSync(endpointOf(daemon.sockPath).log, "utf8").slice(-4000),
        { cause: error },
      );
    }
  },
);

(process.platform === "darwin" ? test : test.skip)(
  "one named bundle serves two WebKit terminals and a Node terminal across GUI replacement and a live engine change",
  async () => {
    const root = testDir("ccb-wk-engine-");
    const { bundle, helperPath } = stageRenderer(root);
    const config = (name: string, engine: string, renderer = "native") => {
      const file = path.join(root, name + ".json");
      fs.writeFileSync(
        file,
        JSON.stringify({
          globals: { renderer, nativeEngine: engine },
          variables: { marker: { kind: "input", path: "model.display_name" } },
          segments: { engineTest: { template: "{{ .marker }}" } },
          root: { h: ["engineTest", "settings"] },
        }),
      );
      return file;
    };
    const page = config("page", "webkit"),
      node = config("node", "node");
    const daemon = await spawnIsolatedDaemon("ccb-wk-host", (env) => ({
      bin: process.execPath,
      args: daemonArgs(path.resolve("dist/index.mjs"), env),
    }));
    const draw = async (sid: string, file: string, nonce: string) => {
      const body = renderBody(sid, root, {}, ["cc-candybar", "--config", file]);
      const frame = await frameRequest(daemon.sockPath, {
        ...body,
        client: { kind: "node", bundle, source: null },
        env: { ...TEST_ENV, CC_CANDYBAR_NAME: "worktree" },
        hookData: {
          ...body.hookData,
          model: { id: "test", display_name: nonce },
        },
      });
      return {
        text: textOf(frame),
        urls: linksOf(frame).map((link) => link.url),
      };
    };
    const observed = async (
      sid: string,
      file: string,
      nonce: string,
      name: string,
    ) => {
      const answer = await draw(sid, file, nonce);
      expect(answer.text).toContain(nonce);
      expect(answer.urls.some((url) => url.includes("/" + name + "/"))).toBe(
        true,
      );
    };
    const pid = async (name: string) => {
      const response = await sendDaemonRequest(daemon.sockPath, {
        v: PROTOCOL_VERSION,
        kind: "stats",
      });
      if (!response.ok || !("stats" in response))
        throw new Error(JSON.stringify(response));
      const reported = response.stats.renderers.find(
        (r) => r.name === name,
      )?.process;
      if (reported?.kind !== "process")
        throw new Error("no process for " + name);
      return reported.memory.pid;
    };
    try {
      await observed("one", page, "first-webkit", "worktree~webkit");
      await observed("two", page, "other-webkit", "worktree~webkit");
      const previous = (await draw("two", page, "before-switch")).urls.find(
        (url) => url.includes("/worktree~webkit/"),
      );
      if (!previous) throw new Error("missing WebKit presentation origin");
      await observed("local", node, "first-node", "worktree");
      const helper = await pid("worktree~webkit"),
        independent = await pid("worktree");
      const owner = {
        pid: helper,
        engine: "webkit",
        usage: { kind: "unread", why: "no JavaScriptCore heap measurement" },
      } as const;
      const measure = await chargeProbe(processLauncher, "darwin")([owner]);
      expect(measure(owner)).toMatchObject({
        kind: "charged",
        measure: "webkit_phys_footprint",
        bytes: expect.any(Number),
      });
      // Remove only this fixture's executable. The supervisor can retry, but
      // no replacement can serve during the independent Node observation.
      fs.renameSync(helperPath, helperPath + ".held");
      process.kill(helper, "SIGKILL");
      await observed("local", node, "node-during-recovery", "worktree");
      expect(await pid("worktree")).toBe(independent);
      const unavailable =
        /renderer worktree~webkit.*(?:down|disconnected|SIGKILL)/s;
      await expect(draw("one", page, "while-down")).rejects.toThrow(
        unavailable,
      );
      fs.renameSync(helperPath + ".held", helperPath);
      await eventually(
        async () => {
          const answer = await draw("one", page, "fresh-after-restart").catch(
            (reason: unknown) => {
              if (unavailable.test(String(reason)))
                return { text: "", urls: [] };
              throw reason;
            },
          );
          return (
            answer.text.includes("fresh-after-restart") &&
            answer.urls.some((url) => url.includes("/worktree~webkit/"))
          );
        },
        () => "the replacement answers fresh terminal input from WebKit",
      );
      const replacement = await pid("worktree~webkit");
      expect(replacement).not.toBe(helper);
      const windowConfig = config("window", "webkit", "web");
      const panel = (pattern: RegExp) =>
        eventually(
          () =>
            pattern.test(
              fs.readFileSync(endpointOf(daemon.sockPath).log, "utf8"),
            ),
          () => "the attached page reports " + pattern,
        );
      await observed(
        "one",
        windowConfig,
        "with-attached-panel",
        "worktree~webkit",
      );
      await panel(/panel sid="one" content rows=[1-9]/);
      await observed("one", page, "closing-panel", "worktree~webkit");
      await panel(/panel sid="one" detached/);
      await observed("one", page, "without-panel", "worktree~webkit");
      expect(await pid("worktree~webkit")).toBe(replacement);
      config("page", "node");
      await eventually(
        async () => {
          const answer = await draw("two", page, "live-rebind");
          return (
            answer.text.includes("live-rebind") &&
            answer.urls.some((url) => url.includes("/worktree/"))
          );
        },
        () => "the existing terminal switches back to Node",
      );
      const stale = await clickAnswer(daemon.sockPath, previous);
      expect(stale.ok).toBe(false);
      expect(JSON.stringify(stale)).toContain(
        "switched from renderer worktree~webkit to worktree",
      );
    } catch (error) {
      throw new Error(
        String(error) +
          "\n" +
          fs
            .readFileSync(endpointOf(daemon.sockPath).log, "utf8")
            .split("\n")
            .slice(-45)
            .join("\n"),
      );
    }
  },
  120000,
);

test("an unavailable GUI preserves the selected binding until its config changes back to Node", async () => {
  const root = testDir("ccb-no-gui-");
  const bundle = stageBundle(root);
  const config = path.join(root, "bar.json");
  const select = (engine: string) =>
    fs.writeFileSync(
      config,
      JSON.stringify({
        globals: { nativeEngine: engine },
        segments: { mark: { template: "terminal is fresh" } },
        root: { h: ["mark"] },
      }),
    );
  select("webkit");
  const daemon = await spawnIsolatedDaemon("ccb-no-gui", (env) => ({
    bin: process.execPath,
    args: daemonArgs(path.resolve("dist/index.mjs"), env),
  }));
  const ask = () =>
    frameRequest(daemon.sockPath, {
      ...renderBody("headless", root, {}, ["cc-candybar", "--config", config]),
      client: { kind: "node", bundle, source: null },
      env: { ...TEST_ENV, CC_CANDYBAR_NAME: "remote" },
    });
  const down =
    /renderer remote~webkit.*(?:down|requires a macOS GUI|Missing cc-candybar-window)/s;
  await expect(ask()).rejects.toThrow(down);
  select("node");
  await eventually(async () => {
    try {
      return textOf(await ask()).includes("terminal is fresh");
    } catch (reason) {
      if (down.test(String(reason))) return false;
      throw reason;
    }
  }, "the headless session can change its binding with the GUI still unavailable");
  const answer = await ask();
  const response = await sendDaemonRequest(daemon.sockPath, {
    v: PROTOCOL_VERSION,
    kind: "stats",
  });
  if (!response.ok || !("stats" in response))
    throw new Error(JSON.stringify(response));
  expect(
    response.stats.renderers.map((renderer) => renderer.name),
  ).not.toContain("remote~webkit");
  expect(linksOf(answer).some((link) => link.url.includes("/remote/"))).toBe(
    true,
  );
}, 60000);
