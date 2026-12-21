// Exercise the packaged page against the real daemon and WebKit process tree.
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { daemonArgs } from "../../../src/daemon/acquire";
import { TEST_ENV } from "../../helpers/session-environment";
import { stagePanel, stageBundle } from "../../helpers/packaged-webkit";
import { PROTOCOL_VERSION } from "../../../src/daemon/foundations/protocol";
import { ALL_GESTURES, HOVER } from "../../../src/click/gesture.js";
import { openFrameStream } from "../../../src/daemon/client-frames.js";
import { panelRows } from "../../../src/bar-window/panel-rows.js";
import { linksOf } from "../../../src/click/read";
import { textOf } from "../../../src/render/frame";
import { endpointOf } from "../../../scripts/lib/daemon/wire";
import { chargeProbe } from "../../../src/daemon/memory-report";
import { processLauncher } from "../../helpers/host";
import {
  clickAnswer,
  frameRequest,
  renderBody,
} from "../../helpers/daemon-e2e";
import { sendDaemonRequest } from "../../helpers/daemon-request";
import { spawnIsolatedDaemon } from "../../helpers/spawn-isolated-daemon";
import { eventually, testDir } from "../../helpers/test-end";

(process.platform === "darwin" ? test : test.skip)(
  "direct WebKit panels release hidden documents and accept the displayed link in the right session",
  async () => {
    const root = testDir("ccb-direct-panel-");
    const { bundle, probe } = stagePanel(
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
        },
        actions: {
          choose: { set: "picked", to: "plain", on: { "alt+left": "modify" } },
          modify: { do: ["markModified", "applyLook"] },
          markModified: { set: "picked", to: "modified" },
          applyLook: {settings:[{key:"shade",value:"muted"},
            {preset:"default",placement:"mark",segment:"mark",setting:"leftEndcap",value:"prism"},
            {preset:"default",placement:"mark",segment:"mark",setting:"rightEndcap",value:"flame"}]},
        },
        segments: {
          mark: {
            template:
              '{{ .marker }} {{ if eq .marker "returned" }}{{ action "markModified" "latest" }}{{ else }}{{ action "choose" "choose" }}{{ end }} {{ .picked }} {{ .trap }} {{ .shade.effective }}/{{ .settings.leftEndcap }}/{{ .settings.rightEndcap }} {{ if eq .hover "choose" }}over-item{{ end }}',
          },
        },
        root: { h: ["mark"] },
      }),
    );
    const daemon = await spawnIsolatedDaemon("ccb-direct-host", (env) => ({
      bin: process.execPath,
      args: daemonArgs(path.resolve("dist/index.mjs"), env),
    }));
    const draw = (sid: string, label = sid) => {
      const body = renderBody(sid, root, {}, [
        "cc-candybar",
        "--config",
        config,
      ]);
      return frameRequest(daemon.sockPath, {
        ...body,
        client: { kind: "node", bundle, source: null },
        env: { ...TEST_ENV, CC_CANDYBAR_NAME: "direct" },
        hookData: {
          ...body.hookData,
          model: { id: "test", display_name: label },
        },
      });
    };
    const a = "alpha-private-bar",
      b = "beta-private-bar";
    // This fixture has no real terminal to order in. Supply the native
    // state transitions in the same task as each competing browser event.
    const panel = (sid: string, script: string) =>
      probe(
        sid,
        `
        const work = opener.panelWork;
        const views = () => work.views.get(marker);
        const notices = () => work.notices.get(marker) ?? 0;
        const state = state => opener.receiveWindow({
          ...opener.testAttachments.get(marker), kind:"panelState", state, reason:""
        });
        ${script}`,
      );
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
    try {
      await draw(a);
      expect(await probe(a, "return panelWork.scriptPolicy()", "owner")).toEqual({
        wasm: true,
        stringEval: "blocked",
      });
      const children = () => probe("", "", "children");
      const show = (session: string) => probe(session, "", "show");
      const hide = (session: string) => probe(session, "", "hide");
      await show(a);
      // A changed hook forces a request to the WebKit renderer. A cached
      // answer here could pass even if the two event loops were shared.
      const paint = probe(a, `
        const start = performance.now();
        opener.webkit.messageHandlers.paintStarted.postMessage("start");
        while (performance.now() - start < 200) {}
        return Date.now();
      `, "child");
      const started = path.join(root, "dist/bar-window/paint-started");
      await eventually(() => fs.existsSync(started), "the child to enter its long paint");
      const changed = await draw(a, "inside-paint");
      const answered = Date.now();
      expect(textOf(changed)).toContain("inside-paint");
      expect(answered).toBeLessThan(Number(await paint));
      await draw(a);
      await panel(a, `work.empty.add("${b}"); return true;`);
      await draw(b);
      await eventually(async () => (await probe(b, "return panelWork.views.has(marker)", "owner")) === true,
        "initial measurement of the empty session");
      expect(await children()).toEqual([a]);
      // The first usable measurement must be possible without a child.
      await probe(b, "panelWork.empty.delete(marker);panelWork.changed(marker);return true", "owner");
      await eventually(() => fs.readFileSync(endpointOf(daemon.sockPath).log, "utf8").includes('panel sid="' + b + '" content rows=1'), "the first nonempty height");
      expect(await children()).toEqual([a]);
      const hiddenChanges = await probe(b, `
        const work=panelWork, before=work.views.get(marker);
        work.changed(marker);work.changed(marker);
        return work.views.get(marker)-before;`, "owner");
      expect(hiddenChanges).toBe(0);
      await show(b);
      expect(await children()).toEqual([a,b]);
      // A returning picture keeps up with changes before it accepts input.
      const changes = await panel(b, `
        work.holding = true;
        try {
          const before=views();
          state("covered");
          work.changed(marker);work.changed(marker);
          const pending=work.held.length;
          work.flush();
          await work.settled();
          const current=views()-before;
          state("ready");
          return {pending,current,shown:views()-before};
        } finally {
          work.holding=false;
          work.flush();
        }`);
      expect(changes).toEqual({pending:1,current:1,shown:1});
      // Return during an unexpired hold. Neither the return nor a change
      // in WebKit's document visibility can start a second full hold.
      const deadlines = await panel(b, `
        const clock = opener.performance, delays = [];
        let time = clock.now();
        Object.defineProperty(clock, "now", {configurable:true, value:()=>time});
        const timer = window.setTimeout;
        window.setTimeout = (fn, delay) => { delays.push(delay); return timer(fn, delay); };
        try {
          work.holds.set(marker, 10000);
          work.changed(marker);
          state("covered");
          await work.settled();
          time += 9000;
          state("covered");
          state("ready");
          time += 400;
          document.dispatchEvent(new Event("visibilitychange"));
          return delays;
        } finally {
          window.setTimeout = timer;
          delete clock.now;
          work.holds.delete(marker);
          work.changed(marker);
        }`);
      expect(deadlines).toEqual([1000, 600]);
      // The reply can age while native orders the window in, even if the
      // renderer never sends a second change notice.
      const expired = await panel(b, `
        const clock = opener.performance;
        let time = clock.now();
        Object.defineProperty(clock, "now", {configurable:true, value:()=>time});
        try {
          work.holds.set(marker, 40);
          work.changed(marker);
          state("covered");
          await work.settled();
          const seen = views();
          time += 80;
          work.holds.delete(marker);
          await state("ready");
          return [views()-seen,document.querySelector("main").dataset.phase];
        } finally {
          delete clock.now;
          work.holds.delete(marker);
        }`);
      expect(expired).toEqual([1, "live"]);
      // A one-millisecond hold can expire on every return trip. Force the
      // panel clock past it on each read. End the short holds after three
      // retries so a regression reports the excess reads instead of hanging.
      const short = await panel(b, `
        const clock = opener.performance;
        let time = clock.now();
        const seen = views();
        Object.defineProperty(clock, "now", {configurable:true, value:()=>{
          if (views()-seen > 3) work.holds.delete(marker);
          return time += 2;
        }});
        try {
          work.holds.set(marker, 1);
          work.changed(marker);
          await state("covered");
          await work.settled();
          const before = views();
          await state("ready");
          return [views()-before,document.querySelector("main").dataset.phase];
        } finally {
          delete clock.now;
          work.holds.delete(marker);
          work.changed(marker);
        }`);
      expect(short).toEqual([1, "live"]);
      const rest = await parity(a);
      await parity(b);
      expect(
        await probe(
          a,
          `const fonts=await document.fonts.load('12px "Candybar Powerline"','\uE0B0');return {font:fonts.length>0,layout:getComputedStyle(document.querySelector("main")).whiteSpace};`,
        ),
      ).toEqual({ font: true, layout: "pre" });
      const choose = "document.querySelector('[data-action=choose]')";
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
      expect(await parity(b)).toBe(rest);
      // An ordered-out menu loses its document. Its replacement still
      // shows the scrolled rows and accepts the next press in sequence.
      const offset = await probe(a, "document.body.scrollTop = 16; return document.body.scrollTop");
      expect(offset).toBeGreaterThan(0);
      await hide(a);
      await show(a);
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
        async () => textOf(await draw(a)).includes("modified clean muted/prism/flame"),
        () => "the modified action to arrive once in the right session",
      );
      expect(textOf(await draw(b))).toContain("untouched clean");
      await probe(b, `${choose}.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0}));return true;`);
      await eventually(async () => textOf(await draw(b)).includes("plain clean"),"the previous document's first press");
      await hide(b);
      expect(await children()).toEqual([a]);
      const before = await probe(b, "return panelWork.views.get(marker)", "owner");
      expect(textOf(await draw(b, "returned"))).toContain("returned");
      expect(await probe(b, "return panelWork.views.get(marker)", "owner")).toEqual(before);
      // [LAW:no-ambient-temporal-coupling] Native must observe the current layout before accepting a press.
      // Sequences belong to the attachment even across replacement documents.
      await probe(b, `
        const receive = window.receiveWindow;
        const gate = new Promise(resolve => { window.allowReady = resolve; });
        window.receiveWindow = message => {
          if (message.session !== marker || message.state !== "ready") return receive(message);
          window.receiveWindow = receive;
          return gate.then(() => receive(message));
        };
        return true;`, "owner");
      await show(b);
      expect(await probe(b, "", "geometry")).toMatchObject({ acceptsInput: false });
      await probe(b, "window.allowReady(); delete window.allowReady; return true", "owner");
      await eventually(async () => {
        const geometry = await probe(b, "", "geometry");
        return !!geometry && typeof geometry === "object" &&
          "acceptsInput" in geometry && geometry.acceptsInput === true;
      }, "the native panel to accept input after the page is ready");
      const revealed = await panel(b, `
        const accepted = !document.querySelector('[data-action=markModified]')
          .dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,cancelable:true,button:0}));
        return {accepted, draws:views()-${before}};`);
      expect(revealed).toEqual({ accepted: true, draws: 1 });
      await eventually(
        async () => textOf(await draw(b)).includes("modified clean"),
        "the control displayed immediately on reveal",
      );

      const scope = (sid: string) =>
        `return opener.testAttachments.get('${sid}').attachment`;
      const previousA = await probe(a, scope(a)),
        previousB = await probe(b, scope(b));
      await probe(
        b,
        "window.originalBar=document.querySelector('main');return true",
      );
      expect(await probe(a, "", "close")).toBe(true);
      await eventually(
        async () => (await probe(a, "return testAttachments.get(marker)?.attachment", "owner")) !== previousA,
        () => "a new attachment after child failure",
      );
      expect(await probe(b, scope(b))).toBe(previousB);
      expect(
        await probe(
          b,
          "return window.originalBar===document.querySelector('main')",
        ),
      ).toBe(true);
      expect(textOf(await draw(a))).toContain("modified clean");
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
    const bundle = stageBundle(root);
    const helperPath = path.join(root, "bin", "cc-candybar-window");
    // Existing checkout builds are verified by the same script as packaging.
    execFileSync("bar-window-native/build.sh", ["bin/cc-candybar-window"]);
    fs.mkdirSync(path.dirname(helperPath));
    fs.copyFileSync(path.resolve("bin/cc-candybar-window"), helperPath);
    fs.cpSync(
      path.resolve("dist/bar-window"),
      path.join(root, "dist/bar-window"),
      { recursive: true },
    );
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
