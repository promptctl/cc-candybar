import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { gzipSync } from "node:zlib";
import { sendRender } from "../../../scripts/lib/daemon/requests";
import { daemonArgs } from "../../../src/daemon/acquire";
import { frameRequest, renderBody } from "../../helpers/daemon-e2e";
import { sessionProbe } from "../../helpers/stage-window-replay";
import { stagePanel } from "../../helpers/packaged-webkit";
import { spawnIsolatedDaemon } from "../../helpers/spawn-isolated-daemon";
import { eventually, testDir } from "../../helpers/test-end";
import { windowTerminal } from "../../helpers/window-terminal";

(process.platform === "darwin" ? test : test.skip)(
  "record a live narrow pending cell and a menu shrunk to the statusline's rows",
  async () => {
    const root = testDir("ccb-replay-");
    const marker = "REPLAY";
    const { bundle, assets, probe } = stagePanel(
      root,
      sessionProbe("window-session") +
        "\nCandybarSession.captureWindowSession();",
    );
    fs.writeFileSync(
      path.join(assets, "fixture-terminal"),
      "146 columns, 36 rows",
    );
    // This recording needs an actually presentable child; native wheel tests
    // separately cover panels hidden by other windows.
    fs.writeFileSync(path.join(assets, "fixture-terminal-frontmost"), "");
    const config = path.join(root, "replay.json");
    const pipe = path.join(root, "source");
    execFileSync("mkfifo", [pipe]);
    fs.writeFileSync(
      config,
      JSON.stringify({
        globals: { renderer: "web", transitions: false, menuTimeout: 120 },
        variables: {
          phase: { kind: "input", path: "model.display_name" },
          delayed: {
            kind: "shell",
            command: "cat " + JSON.stringify(pipe),
            cache: { never: true },
          },
        },
        segments: {
          mark: { template: marker },
          value: {
            template:
              '{{ if eq .phase "pending" }}{{ .delayed }}{{ else }}held-width{{ end }}',
          },
          end: { template: '{{ link "https://example.org/replay" "END" }}' },
        },
        root: {
          h: [{ seg: "mark", settings: { effect: "wheel" } }, "value", "end"],
        },
      }),
    );
    const terminal = await windowTerminal(root, "replay");
    const { tty, pane } = terminal;
    tty("split-window", "-d", "-h", "-l", "83", "-t", pane, "sleep 900");
    // Claude's pane keeps 21 of the window's 35 rows, a pane tiled below
    // it, and Claude Code shows five statusline rows in 21, which the panel
    // lies over: the 9-row menu is fitted into those five rows' 80px.
    tty("split-window", "-d", "-v", "-l", "13", "-t", pane, "sleep 900");
    const columns = Number(
      tty("display-message", "-p", "-t", pane, "#{pane_width}"),
    );
    const daemon = await spawnIsolatedDaemon("rp", (env) => ({
      bin: process.execPath,
      args: daemonArgs(path.resolve("dist/index.mjs"), env),
    }));
    const base = renderBody(
      "replay-session",
      root,
      { termCols: columns, termRows: 36 },
      ["cc-candybar", "--config", config],
    );
    const request = (phase: string) => ({
      ...base,
      ...terminal.hints,
      client: { kind: "node" as const, bundle, source: null },
      hookData: {
        ...base.hookData,
        model: { id: "fixture", display_name: phase },
      },
    });
    const show = (script: string) => probe(marker, script);
    const mark = async (name: string, condition: string) => {
      await eventually(
        async () => (await show(condition)) === true,
        () => "live checkpoint " + name,
      );
      return await show(
        `opener.recordedSession(${JSON.stringify(name)}); return opener.recordedSession().events.at(-1).layout.endRunX;`,
      );
    };
    await frameRequest(daemon.sockPath, request("ready"));
    const nativeGeometry = await probe(marker, "", "geometry");
    let lastReady: unknown;
    await eventually(
      async () => {
        const observation = (await show(`
          const bar=document.querySelector('main');
          const frames=opener.recordedSession().frames;
          const textOf=frame=>frame.dom.flat().map(run=>run.text??"").join("");
          const events=opener.recordedSession().events;
          return {
            readyFrame:frames.some(frame=>frame.dom.flat().some(run=>run.text.includes("held-width"))),
            text:bar?.textContent?.slice(0,180)??"",
            layout:{rows:bar?.children.length??0,clientHeight:bar?.clientHeight??0,lineHeight:bar?.style.lineHeight??""},
            children:Array.from(opener.testChildWindows.entries()).map(([attachment,child])=>({attachment,closed:child.closed,text:child.document.body?.textContent?.slice(0,120)??""})),
            panelStates:events.filter(event=>event.kind==="command"&&event.command?.kind==="panelState").slice(-5).map(event=>event.command),
            frames:frames.slice(-8).map(frame=>({session:frame.session,kind:frame.kind,text:textOf(frame).slice(0,120)}))
          };
        `)) as {
          readyFrame: boolean;
          text: string;
          layout: { rows: number; clientHeight: number; lineHeight: string };
          children: { attachment: string; closed: boolean; text: string }[];
          panelStates: unknown[];
          frames: { session: string; kind: string; text: string }[];
        };
        lastReady = { ...observation, nativeGeometry };
        return observation.readyFrame && observation.text.includes("held-width");
      },
      () => "live checkpoint narrow-ready; last=" + JSON.stringify(lastReady),
    );
    const before = (await show(
      'opener.recordedSession("narrow-ready"); return opener.recordedSession().events.at(-1).layout.endRunX;',
    )) as number;
    // Exercise a real hover trail and retained color paints without depending
    // on whether this native window is on an active physical display.
    await show(
      `const el=document.querySelector('[data-run]'); for(const x of [1,12]) el.dispatchEvent(new PointerEvent("pointermove",{bubbles:true,clientX:x,clientY:2}));return true`,
    );
    await eventually(
      async () =>
        (await show(`window.stepRecordedDisplay();
      const frames=opener.recordedSession().frames.filter(f=>f.kind==="paint");
      return new Set(frames.map(f=>JSON.stringify(f.rows))).size>=2;`)) ===
        true,
      "two distinct live local color paints",
    );
    // Exercise the positive trail case on a locked or reduced-motion Mac.
    // The recording includes these display inputs and real canvas pixels.
    // [LAW:no-ambient-temporal-coupling] A future color change can wait on a timer
    // before WebKit queues RAF. Wait for and step that frame.
    try {
      const reducedMotion = await show(`
      // [LAW:locality-or-seam] The probe runs in the opener; patch the attached page's media API.
      const query = Object.getOwnPropertyDescriptor(window.MediaQueryList.prototype,"matches");
      const motionQuery = "(prefers-reduced-motion: reduce)";
      const setReducedMotion = (matches) => Object.defineProperty(window.MediaQueryList.prototype,"matches",{...query, get(){
        return this.media === motionQuery ? matches : query.get.call(this);
      }});
      const hidden = Object.getOwnPropertyDescriptor(document,"hidden");
      window.restorePointerTrailProbe = () => {
        if(hidden)Object.defineProperty(document,"hidden",hidden);else delete document.hidden;
        Object.defineProperty(window.MediaQueryList.prototype,"matches",query);
        document.dispatchEvent(new Event("visibilitychange"));
      };
      const canvas = document.querySelector("#prism-wake");
      window.pointerTrailProbe = () => {
        if (!canvas || !canvas.width || !canvas.height)
          return { painted: false, width: canvas?.width ?? 0, height: canvas?.height ?? 0,
            clientWidth: canvas?.clientWidth ?? 0, clientHeight: canvas?.clientHeight ?? 0 };
        const scale = window.devicePixelRatio || 1;
        const x = Math.floor(4 * scale);
        const y = 0;
        const width = Math.min(Math.ceil(48 * scale), canvas.width - x);
        const height = Math.min(Math.ceil(24 * scale), canvas.height - y);
        const pixels = canvas.getContext("2d").getImageData(x,y,width,height).data;
        let alphaPixels = 0;
        for(let i=3;i<pixels.length;i+=4) if(pixels[i]>0) alphaPixels++;
        return { painted: alphaPixels > 0, alphaPixels, width: canvas.width, height: canvas.height,
          clientWidth: canvas.clientWidth, clientHeight: canvas.clientHeight,
          hidden: document.hidden, reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
          pointers: opener.recordedSession().events.filter(e=>e.kind==="pointer").slice(window.pointerTrailEventBaseline).map(e=>({motion:e.motion,state:e.state})) };
      };
      Object.defineProperty(document,"hidden",{configurable:true,value:false});
      setReducedMotion(true);
      if (!window.matchMedia(motionQuery).matches) throw Error("Could not enable the reduced-motion test precondition");
      setReducedMotion(false);
      document.dispatchEvent(new Event("visibilitychange"));
      const bar = document.querySelector("main");
      const bounds = canvas.getBoundingClientRect();
      window.pointerTrailEventBaseline = opener.recordedSession().events.filter(e=>e.kind==="pointer").length;
      for(const x of [bounds.left+8,bounds.left+38]) bar.dispatchEvent(new PointerEvent("pointermove",{bubbles:true,clientX:x,clientY:bounds.top+8}));
      return window.matchMedia(motionQuery).matches;`);
      // [LAW:verifiable-goals] Prove the child's animation precondition before waiting for paint.
      expect(reducedMotion).toBe(false);
      let lastTrailProbe: unknown;
      await eventually(async () => {
        await show("window.stepRecordedDisplay();");
        lastTrailProbe = await show("return window.pointerTrailProbe();");
        return (lastTrailProbe as { painted?: boolean }).painted === true;
      }, () => "a positive pointer-trail paint; last=" + JSON.stringify(lastTrailProbe));
      const trailPainted = await show(`
        opener.recordedSession("pointer-trail");
        return opener.recordedSession().events.at(-1).layout.trailPainted;
      `);
      expect(trailPainted).toBe(true);
    } finally {
      await show(`
        const restore = window.restorePointerTrailProbe;
        delete window.restorePointerTrailProbe;
        delete window.pointerTrailProbe;
        delete window.pointerTrailEventBaseline;
        if (typeof restore === "function") restore();
        return true;`);
    }
    const answer = await sendRender(
      daemon.sockPath,
      request("pending"),
      "frame",
    );
    expect(answer).toMatchObject({ ok: true, frame: {} });
    const waiting = await mark(
      "narrow-pending",
      "return document.querySelector('main').textContent.includes('…')",
    );
    expect(before).toEqual(expect.any(Number));
    expect(waiting).toEqual(expect.any(Number));
    expect(Math.abs(Number(waiting) - Number(before))).toBeLessThanOrEqual(
      1 / 32,
    );
    await eventually(() => {
      let descriptor: number;
      try {
        descriptor = fs.openSync(
          pipe,
          fs.constants.O_WRONLY | fs.constants.O_NONBLOCK,
        );
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENXIO") return false;
        throw error;
      }
      try {
        fs.writeFileSync(descriptor, "recovered");
      } finally {
        fs.closeSync(descriptor);
      }
      return true;
    }, "the pending source reader");
    await mark(
      "recovered",
      "return document.querySelector('main').textContent.includes('recovered')",
    );
    for (const label of ["🍫", "🎨 look •"]) {
      await eventually(
        async () =>
          (await show(
            `const el=Array.from(document.querySelectorAll('[role=button]')).find(n=>n.textContent.trim()===${JSON.stringify(label)}); if(!el)return false;el.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0}));return true;`,
          )) === true,
        () => "the menu control " + label,
      );
    }
    await mark(
      "fitted-menu",
      "const bar=document.querySelector('main');const rows=bar.children.length;return rows===9 && bar.clientHeight===80 && Math.abs(rows*parseFloat(bar.style.lineHeight)-bar.clientHeight)<0.1;",
    );
    // Export while the capture is live. An event recorded before the bridge
    // serializes the returned arrays must belong only to the next export.
    const recording = await show(`
      const snapshot = opener.recordedSession();
      opener.recordedSession("after-export", window);
      if (snapshot.events.length !== snapshot.end.events)
        throw Error("a later event changed the exported recording");
      return snapshot;`);
    const encoded = gzipSync(JSON.stringify(recording));
    const output = process.env.CANDYBAR_SESSION_CAPTURE;
    if (output) fs.writeFileSync(output, encoded);
    expect(encoded.length).toBeGreaterThan(0);
  },
  75000,
);
